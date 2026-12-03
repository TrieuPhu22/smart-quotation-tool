"use strict";

// Data and DOM helpers
const $ = (id) => document.getElementById(id);
const money = (amount) =>
  amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }) + " USD";
const quoteDateToday = () =>
  new Date().toLocaleDateString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
  });
function updateQuoteDatePreview() {
  $("preview-date").textContent = quoteDateToday();
}

const fields = [
  "customer",
  "carrier",
  "pol",
  "pod",
  "commodity",
  "transitTime",
  "term",
  "mode",
  "shipmentType",
  "validityType",
  "quoteValidUntil",
  "qty",
  "type",
  "teuFactor45",
  "cbm",
  "kg",
  "packages",
  "bl",
  "shipment",
  "notes",
  "salesName",
  "salesRole",
  "salesPhone",
  "salesEmail",
  "vatMode",
  "quoteLanguage",
  "markup",
];

function containerLinesFromValues(values) {
  return Array.isArray(values.containers) && values.containers.length
    ? values.containers
    : [{ qty: values.qty, type: values.type }];
}

function containerLines() {
  return [
    { qty: $("qty").value, type: $("type").value },
    ...Array.from($("extra-containers").children, (row) => ({
      qty: row.querySelector(".container-qty").value,
      type: row.querySelector(".container-type").value,
    })),
  ];
}

// Minh họa thuật toán quy đổi đơn vị đối với hàng FCL.
// Cộng số container và TEU của từng loại trong cùng lô hàng.
// Ví dụ 2 x 20GP + 1 x 40HC = 3 CONT và 4 TEU.
function containerTotals(lines, factor45) {
  return lines.reduce(
    (total, line) => {
      const qty = Number(line.qty);
      const factor = getTeuFactor(line.type, factor45);
      total.CONT += qty;
      // TEU của một dòng = số lượng container x hệ số TEU của loại đó.
      total.TEU += qty * factor;
      return total;
    },
    { CONT: 0, TEU: 0 },
  );
}

function addContainerRow(data = null) {
  const row = document.createElement("div");
  row.className = "grid container-extra-row";
  const used = new Set(containerLines().map((line) => line.type));
  const options = $("type").cloneNode(true);
  options.removeAttribute("id");
  options.className = "container-type";
  options.setAttribute("aria-label", "Loại container bổ sung");
  const nextType = Array.from(options.options).find(
    (option) => !used.has(option.value),
  );
  options.value = data?.type || nextType?.value || options.value;
  const quantity = document.createElement("input");
  quantity.className = "container-qty";
  quantity.type = "number";
  quantity.min = "1";
  quantity.step = "1";
  quantity.value = data?.qty ?? "1";
  const qtyLabel = document.createElement("label");
  qtyLabel.textContent = "Số lượng container";
  qtyLabel.append(quantity);
  const typeLabel = document.createElement("label");
  typeLabel.textContent = "Loại container";
  typeLabel.append(options);
  const remove = document.createElement("button");
  remove.className = "secondary remove-container";
  remove.type = "button";
  remove.textContent = "Xóa loại này";
  remove.addEventListener("click", () => {
    row.remove();
    calculate();
  });
  row.append(qtyLabel, typeLabel, remove);
  $("extra-containers").append(row);
  return row;
}

const defaultFees = [
  ["Ocean Freight", "", "CONT"],
  ["THC", "", "CONT"],
  ["Seal", "", "CONT"],
  ["Booking Fee", "", "SHIPMENT"],
];
const defaultLclFees = [
  ["Ocean Freight", "", "RT"],
  ["THC", "", "RT"],
  ["Booking Fee", "", "SHIPMENT"],
];

let current = null;
let activeQuoteCode = null;
let quoteCreatedAt = new Date().toISOString();
let records = [];
const selectedHistoryCodes = new Set();
let nextQuoteNumber = 1;
let previousShipmentType = "FCL";
let feeRowsByMode = { FCL: null, LCL: null };

const quoteStatuses = [
  ["draft", "Đang soạn"],
  ["sent", "Đã gửi"],
  ["won", "Đã chốt"],
  ["expired", "Hết hạn"],
];

try {
  records = JSON.parse(localStorage.getItem("smart-quotation-v2") || "[]");
  if (!Array.isArray(records)) records = [];
  const savedNumber = Number(
    localStorage.getItem("smart-quotation-next-code") || "1",
  );
  if (Number.isSafeInteger(savedNumber) && savedNumber > 0) {
    nextQuoteNumber = savedNumber;
  }
} catch (error) {
  records = [];
}

// 109 mã và tên khoản phí theo Danh_muc_109_khoan_phi_FCL_LCL_cap_nhat.docx.
// Đơn vị FCL/LCL được đối chiếu riêng trong feeUnitRules trước khi tính giá.
const feeCatalog = [
  ["BKG", "Booking Fee", ["SHIPMENT", "BL"]],
  ["SEAL", "Seal Fee", ["CONT"]],
  ["OTHC", "Origin THC", ["CONT"]],
  ["BL", "B/L Fee", ["BL"]],
  ["ODOC", "Documentation Fee", ["BL", "SHIPMENT"]],
  ["VGM", "VGM Fee", ["CONT"]],
  ["WEIGH", "Weighing Fee", ["CONT"]],
  ["OHAND", "Origin Handling Fee", ["CONT", "SHIPMENT"]],
  ["TLX", "Telex Release Fee", ["BL", "SHIPMENT"]],
  ["OTRUCK", "Origin Trucking Fee", ["CONT", "TRIP"]],
  ["OCUS", "Export Customs Clearance", ["DOC"]],
  ["CO", "Certificate of Origin Fee", ["DOC"]],
  ["FUM", "Fumigation Fee", ["CONT"]],
  ["PHYTO", "Phytosanitary Fee", ["DOC"]],
  ["OINSP", "Inspection Fee", ["SHIPMENT"]],
  ["STUFF", "Stuffing Fee", ["CONT"]],
  ["LIFT", "Lift-on/Lift-off Fee", ["CONT"]],
  ["EDI", "EDI Fee", ["BL", "SHIPMENT"]],
  ["INFRA", "Port Infrastructure Fee", ["CONT"]],
  ["EMPTY_PICK", "Empty Pickup Fee", ["CONT"]],
  ["PREPULL", "Pre-pull Fee", ["CONT"]],
  ["SI", "Shipping Instruction Fee", ["BL"]],
  ["EXP_LIC", "Export License Service", ["DOC"]],
  ["OF", "Ocean Freight", ["CONT", "TEU"]],
  ["BAF", "Bunker Adjustment Factor", ["CONT", "TEU"]],
  ["BK", "Bunker (BK)", ["TEU", "CONT"]],
  ["CAF", "Currency Adjustment Factor", ["CONT", "PERCENT"]],
  ["LSS", "Low Sulphur Surcharge", ["CONT"]],
  ["EBS", "Emergency Bunker Surcharge", ["CONT"]],
  ["PSS", "Peak Season Surcharge", ["CONT", "TEU"]],
  ["CIC", "Container Imbalance Charge", ["CONT"]],
  ["GRI", "General Rate Increase", ["CONT"]],
  ["PCS", "Port Congestion Surcharge", ["CONT"]],
  ["WRS", "War Risk Surcharge", ["CONT"]],
  ["ISPS", "ISPS / Security Fee", ["CONT", "BL"]],
  ["ECA", "ECA Surcharge", ["CONT"]],
  ["ETS", "Emissions Trading Surcharge", ["CONT", "TEU"]],
  ["CANAL", "Canal Surcharge", ["CONT"]],
  ["TSHIP", "Transshipment Fee", ["CONT"]],
  ["EMER", "Emergency Surcharge", ["CONT"]],
  ["EQUIP", "Equipment Surcharge", ["CONT"]],
  ["IMO2020", "IMO 2020 Surcharge", ["CONT"]],
  ["AMS", "AMS Fee", ["BL", "SHIPMENT"]],
  ["ISF", "Importer Security Filing Fee", ["DOC"]],
  ["ENS", "Entry Summary Declaration Fee", ["BL", "SHIPMENT"]],
  ["ACI", "Advance Commercial Information Fee", ["BL", "SHIPMENT"]],
  ["AFR", "Advance Filing Rules Fee", ["BL", "SHIPMENT"]],
  ["MANIFEST", "Manifest Fee", ["BL"]],
  ["AFS", "Advance Filing Service", ["DOC"]],
  ["DTHC", "Destination THC", ["CONT"]],
  ["DO", "Delivery Order Fee", ["BL", "SHIPMENT"]],
  ["DDOC", "Destination Documentation Fee", ["BL", "SHIPMENT"]],
  ["DHAND", "Destination Handling Fee", ["CONT", "SHIPMENT"]],
  ["CLEAN", "Container Cleaning Fee", ["CONT"]],
  ["MAINT", "Container Maintenance Fee", ["CONT"]],
  ["DCUS", "Import Customs Clearance", ["DOC"]],
  ["DUTY", "Import Duty", ["PERCENT"]],
  ["IVAT", "Import VAT", ["PERCENT"]],
  ["DTRUCK", "Destination Trucking Fee", ["CONT", "TRIP"]],
  ["UNSTUFF", "Unstuffing Fee", ["CONT"]],
  ["EMPTY_RET", "Empty Return Fee", ["CONT"]],
  ["DEPOT", "Depot Handling Fee", ["CONT"]],
  ["DINSP", "Import Inspection Fee", ["SHIPMENT"]],
  ["IMP_LIC", "Import License Service", ["DOC"]],
  ["QUAR", "Quarantine Fee", ["SHIPMENT"]],
  ["CFS", "CFS Fee", []],
  ["CONSOL", "Consolidation Fee", []],
  ["DECON", "Deconsolidation Fee", []],
  ["PALLETIZE", "Palletizing Fee", ["PALLET"]],
  ["DG", "Dangerous Goods Surcharge", ["CONT"]],
  ["REEFER", "Reefer Surcharge", ["CONT"]],
  ["PLUGIN", "Reefer Plug-in Fee", ["CONT/DAY"]],
  ["OOG", "Out of Gauge Surcharge", ["CONT"]],
  ["HEAVY", "Heavy Weight Surcharge", ["CONT"]],
  ["LASH", "Lashing Fee", ["CONT"]],
  ["PTI", "Pre-trip Inspection Fee", ["CONT"]],
  ["GENSET", "Genset Fee", ["CONT/DAY"]],
  ["MONITOR", "Reefer Monitoring Fee", ["CONT/DAY"]],
  ["DEM", "Demurrage", ["CONT/DAY"]],
  ["DET", "Detention", ["CONT/DAY"]],
  ["STORAGE", "Storage Fee", ["CONT/DAY"]],
  ["BLAMD", "B/L Amendment Fee", ["BL/EVENT"]],
  ["BKGAMD", "Booking Amendment Fee", ["BOOKING/EVENT"]],
  ["CANCEL", "Booking Cancellation Fee", ["CONT", "BOOKING"]],
  ["NOSHOW", "No-show Fee", ["CONT", "BOOKING"]],
  ["LATESI", "Late SI Fee", ["BL"]],
  ["LATEVGM", "Late VGM Fee", ["CONT"]],
  ["COD", "Change of Destination Fee", ["CONT", "BL"]],
  ["WAIT", "Truck Waiting Fee", ["VEHICLE/HOUR"]],
  ["REPAIR", "Container Repair Fee", ["CONT"]],
  ["MISDEC", "Misdeclaration Fee", ["BL", "CONT"]],
  ["RESEAL", "Re-sealing Fee", ["CONT"]],
  ["ROLL", "Rollover Fee", ["CONT"]],
  ["SHUTOUT", "Shut-out Fee", ["CONT"]],
  ["REHANDLE", "Rehandling Fee", ["CONT"]],
  ["OVERTIME", "Overtime Fee", ["HOUR", "SHIPMENT"]],
  ["LATEDO", "Late D/O Service Fee", ["BL", "SHIPMENT"]],
  ["COMBINED_DD", "Combined Demurrage and Detention", ["CONT/DAY"]],
  ["INS", "Cargo Insurance", ["PERCENT"]],
  ["WH", "Warehousing Fee", ["CBM/DAY", "PALLET/DAY"]],
  ["SURVEY", "Survey Fee", ["SHIPMENT"]],
  ["AGENCY", "Agency Fee", ["SHIPMENT"]],
  ["COURIER", "Courier Fee", ["SEND"]],
  ["BANK", "Bank Charge", ["TRANSACTION", "PERCENT"]],
  ["PACK", "Packaging Fee", ["PACKAGE"]],
  ["LABEL", "Labeling Fee", ["LABEL"]],
  ["TOLL", "Road Toll", ["TRIP"]],
  ["LABOR", "Labor Fee", ["PERSON/HOUR"]],
  ["FORWARD", "Forwarding Service Fee", ["SHIPMENT"]],
];

const normalizeFeeName = (name) =>
  name.trim().replace(/\s+/g, " ").toLocaleLowerCase("vi-VN");
const feeByName = new Map(
  feeCatalog.map(([code, name, units]) => [
    normalizeFeeName(name),
    { code, name, units },
  ]),
);
for (const [code, name] of feeCatalog) {
  feeByName.set(normalizeFeeName(code), feeByName.get(normalizeFeeName(name)));
}
feeByName.set("thc", feeByName.get("origin thc"));
feeByName.set("seal", feeByName.get("seal fee"));

// D đối chiếu Danh_muc_109_khoan_phi_FCL_LCL_cap_nhat.docx; C là lựa chọn cũ
// cần lý do theo báo giá gốc. X báo lỗi và không tính tiền.
const feeUnitRules = Object.freeze({
  BKG: {"FCL":{"D":["SHIPMENT","BL"],"C":["CONT","TEU","SET","DOC","OTHER"]},"LCL":{"D":["SHIPMENT","BL"],"C":["RT","W/M","SET","DOC","OTHER"]}},
  SEAL: {"FCL":{"D":["CONT"],"C":["SHIPMENT","SET","OTHER"]},"LCL":{"D":[],"C":[]}},
  OTHC: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","CBM","W/M"],"C":["SHIPMENT","KG","OTHER"]}},
  BL: {"FCL":{"D":["BL"],"C":["SHIPMENT","SET","DOC","OTHER"]},"LCL":{"D":["BL"],"C":["SHIPMENT","SET","DOC","OTHER"]}},
  ODOC: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  VGM: {"FCL":{"D":["CONT"],"C":["SHIPMENT","SET","DOC","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","KG","DOC","OTHER"]}},
  WEIGH: {"FCL":{"D":["CONT"],"C":["SHIPMENT","KG","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["CBM","RT","W/M","OTHER"]}},
  OHAND: {"FCL":{"D":["CONT","SHIPMENT"],"C":["TEU","BL","SET","OTHER"]},"LCL":{"D":["SHIPMENT","RT","W/M"],"C":["BL","CBM","KG","SET","OTHER"]}},
  TLX: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  OTRUCK: {"FCL":{"D":["CONT","TRIP"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":["CBM","TRIP"],"C":["KG","RT","W/M","OTHER"]}},
  OCUS: {"FCL":{"D":["DOC"],"C":["CONT","BL","SET","OTHER"]},"LCL":{"D":["DOC"],"C":["BL","SET","OTHER"]}},
  CO: {"FCL":{"D":["DOC"],"C":[]},"LCL":{"D":["DOC"],"C":[]}},
  FUM: {"FCL":{"D":["CONT"],"C":["CBM","SET","DOC","OTHER"]},"LCL":{"D":["SHIPMENT","CBM"],"C":["KG","RT","W/M","SET","DOC","OTHER"]}},
  PHYTO: {"FCL":{"D":["DOC"],"C":["BL","SET","OTHER"]},"LCL":{"D":["DOC"],"C":["BL","SET","OTHER"]}},
  OINSP: {"FCL":{"D":["SHIPMENT"],"C":["BL","CBM","KG","SET","DOC","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["BL","CBM","KG","RT","W/M","SET","DOC","OTHER"]}},
  STUFF: {"FCL":{"D":["CONT"],"C":["SHIPMENT","CBM","KG","OTHER"]},"LCL":{"D":["CBM","RT","W/M"],"C":["SHIPMENT","KG","OTHER"]}},
  LIFT: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","OTHER"]}},
  EDI: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  INFRA: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["CBM","KG","OTHER"]}},
  EMPTY_PICK: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  PREPULL: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  SI: {"FCL":{"D":["BL"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL"],"C":["SET","DOC","OTHER"]}},
  EXP_LIC: {"FCL":{"D":["DOC"],"C":["BL","SET","OTHER"]},"LCL":{"D":["DOC"],"C":["BL","SET","OTHER"]}},
  OF: {"FCL":{"D":["CONT","TEU"],"C":["OTHER"]},"LCL":{"D":["RT","CBM","W/M"],"C":["KG","OTHER"]}},
  BAF: {"FCL":{"D":["CONT","TEU"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  BK: {"FCL":{"D":["TEU","CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  CAF: {"FCL":{"D":["CONT","PERCENT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M","PERCENT"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  LSS: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","CBM","W/M"],"C":["SHIPMENT","KG","OTHER"]}},
  EBS: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","CBM","W/M"],"C":["SHIPMENT","KG","OTHER"]}},
  PSS: {"FCL":{"D":["CONT","TEU"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  CIC: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["CBM","RT","W/M"],"C":["SHIPMENT","OTHER"]}},
  GRI: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  PCS: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  WRS: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  ISPS: {"FCL":{"D":["CONT","BL"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["CBM","RT","W/M","OTHER"]}},
  ECA: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  ETS: {"FCL":{"D":["CONT","TEU"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  CANAL: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  TSHIP: {"FCL":{"D":["CONT"],"C":["TEU","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["CBM","KG","OTHER"]}},
  EMER: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  EQUIP: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  IMO2020: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","KG","OTHER"]}},
  AMS: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  ISF: {"FCL":{"D":["DOC"],"C":["SET","OTHER"]},"LCL":{"D":["DOC"],"C":["SET","OTHER"]}},
  ENS: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  ACI: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  AFR: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  MANIFEST: {"FCL":{"D":["BL"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL"],"C":["SET","DOC","OTHER"]}},
  AFS: {"FCL":{"D":["DOC"],"C":["SET","OTHER"]},"LCL":{"D":["DOC"],"C":["SET","OTHER"]}},
  DTHC: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":["RT","CBM","W/M"],"C":["SHIPMENT","KG","OTHER"]}},
  DO: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  DDOC: {"FCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["BL","SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  DHAND: {"FCL":{"D":["CONT","SHIPMENT"],"C":["TEU","BL","SET","OTHER"]},"LCL":{"D":["SHIPMENT","RT","W/M"],"C":["BL","CBM","KG","SET","OTHER"]}},
  CLEAN: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  MAINT: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  DCUS: {"FCL":{"D":["DOC"],"C":["CONT","BL","SET","OTHER"]},"LCL":{"D":["DOC"],"C":["BL","SET","OTHER"]}},
  DUTY: {"FCL":{"D":["PERCENT"],"C":[]},"LCL":{"D":["PERCENT"],"C":[]}},
  IVAT: {"FCL":{"D":["PERCENT"],"C":[]},"LCL":{"D":["PERCENT"],"C":[]}},
  DTRUCK: {"FCL":{"D":["CONT","TRIP"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":["CBM","TRIP"],"C":["KG","RT","W/M","OTHER"]}},
  UNSTUFF: {"FCL":{"D":["CONT"],"C":["SHIPMENT","CBM","KG","OTHER"]},"LCL":{"D":["CBM","RT","W/M"],"C":["SHIPMENT","KG","OTHER"]}},
  EMPTY_RET: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  DEPOT: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  DINSP: {"FCL":{"D":["SHIPMENT"],"C":["BL","CBM","KG","SET","DOC","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["BL","CBM","KG","RT","W/M","SET","DOC","OTHER"]}},
  IMP_LIC: {"FCL":{"D":["DOC"],"C":["BL","SET","OTHER"]},"LCL":{"D":["DOC"],"C":["BL","SET","OTHER"]}},
  QUAR: {"FCL":{"D":["SHIPMENT"],"C":["BL","KG","SET","DOC","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["BL","CBM","KG","RT","W/M","SET","DOC","OTHER"]}},
  CFS: {"FCL":{"D":[],"C":[]},"LCL":{"D":["CBM","RT","W/M"],"C":[]}},
  CONSOL: {"FCL":{"D":[],"C":[]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","KG","OTHER"]}},
  DECON: {"FCL":{"D":[],"C":[]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","KG","OTHER"]}},
  PALLETIZE: {"FCL":{"D":["PALLET"],"C":[]},"LCL":{"D":["PALLET"],"C":[]}},
  DG: {"FCL":{"D":["CONT"],"C":["TEU","CBM","KG","OTHER"]},"LCL":{"D":["RT","W/M","SHIPMENT"],"C":["CBM","KG","OTHER"]}},
  REEFER: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  PLUGIN: {"FCL":{"D":["CONT/DAY"],"C":[]},"LCL":{"D":[],"C":[]}},
  OOG: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","CBM","OTHER"]},"LCL":{"D":[],"C":[]}},
  HEAVY: {"FCL":{"D":["CONT"],"C":["TEU","SHIPMENT","KG","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["SHIPMENT","CBM","OTHER"]}},
  LASH: {"FCL":{"D":["CONT"],"C":["CBM","KG","SET","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["CBM","KG","RT","W/M","SET","OTHER"]}},
  PTI: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  GENSET: {"FCL":{"D":["CONT/DAY"],"C":[]},"LCL":{"D":[],"C":[]}},
  MONITOR: {"FCL":{"D":["CONT/DAY"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  DEM: {"FCL":{"D":["CONT/DAY"],"C":[]},"LCL":{"D":[],"C":[]}},
  DET: {"FCL":{"D":["CONT/DAY"],"C":[]},"LCL":{"D":[],"C":[]}},
  STORAGE: {"FCL":{"D":["CONT/DAY"],"C":[]},"LCL":{"D":["CBM/DAY"],"C":[]}},
  BLAMD: {"FCL":{"D":["BL/EVENT"],"C":["SHIPMENT","SET","DOC","OTHER"]},"LCL":{"D":["BL/EVENT"],"C":["SHIPMENT","SET","DOC","OTHER"]}},
  BKGAMD: {"FCL":{"D":["BOOKING/EVENT"],"C":[]},"LCL":{"D":["BOOKING/EVENT"],"C":[]}},
  CANCEL: {"FCL":{"D":["CONT","BOOKING"],"C":["TEU","BL","OTHER"]},"LCL":{"D":["BOOKING"],"C":["BL","RT","W/M","OTHER"]}},
  NOSHOW: {"FCL":{"D":["CONT","BOOKING"],"C":["TEU","BL","OTHER"]},"LCL":{"D":["BOOKING"],"C":["BL","RT","W/M","OTHER"]}},
  LATESI: {"FCL":{"D":["BL"],"C":["DOC","OTHER"]},"LCL":{"D":["BL"],"C":["DOC","OTHER"]}},
  LATEVGM: {"FCL":{"D":["CONT"],"C":["SHIPMENT","DOC","OTHER"]},"LCL":{"D":[],"C":[]}},
  COD: {"FCL":{"D":["CONT","BL"],"C":["TEU","DOC","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["RT","W/M","DOC","OTHER"]}},
  WAIT: {"FCL":{"D":["VEHICLE/HOUR"],"C":[]},"LCL":{"D":["VEHICLE/HOUR"],"C":[]}},
  REPAIR: {"FCL":{"D":["CONT"],"C":["SHIPMENT","OTHER"]},"LCL":{"D":[],"C":[]}},
  MISDEC: {"FCL":{"D":["BL","CONT"],"C":["DOC","OTHER"]},"LCL":{"D":["BL"],"C":["DOC","OTHER"]}},
  RESEAL: {"FCL":{"D":["CONT"],"C":["SHIPMENT","SET","OTHER"]},"LCL":{"D":[],"C":[]}},
  ROLL: {"FCL":{"D":["CONT"],"C":["TEU","BL","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["BL","RT","W/M","OTHER"]}},
  SHUTOUT: {"FCL":{"D":["CONT"],"C":["TEU","BL","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["BL","RT","W/M","OTHER"]}},
  REHANDLE: {"FCL":{"D":["CONT"],"C":["TEU","CBM","KG","OTHER"]},"LCL":{"D":["RT","W/M"],"C":["CBM","KG","OTHER"]}},
  OVERTIME: {"FCL":{"D":["HOUR","SHIPMENT"],"C":[]},"LCL":{"D":["HOUR","SHIPMENT"],"C":[]}},
  LATEDO: {"FCL":{"D":["BL","SHIPMENT"],"C":[]},"LCL":{"D":["BL","SHIPMENT"],"C":[]}},
  COMBINED_DD: {"FCL":{"D":["CONT/DAY"],"C":[]},"LCL":{"D":[],"C":[]}},
  INS: {"FCL":{"D":["PERCENT"],"C":["BL","SET","DOC","OTHER"]},"LCL":{"D":["PERCENT"],"C":["BL","SET","DOC","OTHER"]}},
  WH: {"FCL":{"D":["CBM/DAY","PALLET/DAY"],"C":[]},"LCL":{"D":["CBM/DAY","PALLET/DAY"],"C":[]}},
  SURVEY: {"FCL":{"D":["SHIPMENT"],"C":["BL","SET","DOC","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["BL","CBM","KG","RT","W/M","SET","DOC","OTHER"]}},
  AGENCY: {"FCL":{"D":["SHIPMENT"],"C":["SET","DOC","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["SET","DOC","OTHER"]}},
  COURIER: {"FCL":{"D":["SEND"],"C":["BL","KG","SET","OTHER"]},"LCL":{"D":["SEND"],"C":["BL","KG","SET","OTHER"]}},
  BANK: {"FCL":{"D":["TRANSACTION","PERCENT"],"C":[]},"LCL":{"D":["TRANSACTION","PERCENT"],"C":[]}},
  PACK: {"FCL":{"D":["PACKAGE"],"C":[]},"LCL":{"D":["PACKAGE"],"C":[]}},
  LABEL: {"FCL":{"D":["LABEL"],"C":[]},"LCL":{"D":["LABEL"],"C":[]}},
  TOLL: {"FCL":{"D":["TRIP"],"C":[]},"LCL":{"D":["TRIP"],"C":[]}},
  LABOR: {"FCL":{"D":["PERSON/HOUR"],"C":[]},"LCL":{"D":["PERSON/HOUR"],"C":[]}},
  FORWARD: {"FCL":{"D":["SHIPMENT"],"C":["CONT","TEU","BL","SET","DOC","OTHER"]},"LCL":{"D":["SHIPMENT"],"C":["BL","CBM","KG","RT","W/M","SET","DOC","OTHER"]}},
});


// Minh họa thuật toán đề xuất và kiểm tra đơn vị tính.
// D tự gợi ý; C cần lý do; X báo lỗi và không tính tiền.
function unitRule(entry, shipmentType) {
  return entry ? feeUnitRules[entry.code]?.[shipmentType] || null : null;
}

function unitGrade(entry, shipmentType, unit) {
  if (!unit) return "";
  const rule = unitRule(entry, shipmentType);
  if (rule?.D.includes(unit)) return "D";
  if (rule?.C.includes(unit)) return "C";
  return "X";
}

function needsManualCount(unit, shipmentType) {
  return ["SET", "DOC", "OTHER", "TRIP", "PALLET", "CONT/DAY", "CBM/DAY",
    "PALLET/DAY", "BL/EVENT", "BOOKING", "BOOKING/EVENT", "VEHICLE/HOUR",
    "PERSON/HOUR", "HOUR", "SEND", "TRANSACTION", "PACKAGE", "LABEL",
    "PERCENT"].includes(unit) ||
    (shipmentType === "FCL" && ["CBM", "KG", "RT", "W/M"].includes(unit));
}

function evaluateFeeAmount({ name, rawRate, count, grade, reason, unit, unitLabel }) {
  const rate = Number(rawRate);
  const valid = Boolean(name) && ["D", "C"].includes(grade) &&
    (grade !== "C" || reason !== "") &&
    (unit !== "OTHER" || (unitLabel !== "" && !/[%％]|percent|phần trăm/i.test(unitLabel))) &&
    rawRate !== "" && Number.isFinite(rate) && rate >= 0 &&
    Number.isFinite(count) && count > 0;
  return { valid, amount: valid ? rate * count / (unit === "PERCENT" ? 100 : 1) : null };
}

// So sánh cùng một đơn giá theo các đơn vị được gợi ý; chỉ báo chênh lệch có thể tính được.
function unitDifferenceWarnings(entry, name, rate, unit, rule, counts) {
  if (!entry || !rule || rule.D.length < 2 || !rule.D.includes(unit) ||
      !Number.isFinite(rate) || rate <= 0 || !Number.isFinite(counts[unit])) {
    return [];
  }
  return rule.D.filter((other) => other !== unit &&
      Number.isFinite(counts[other]) && counts[other] > 0)
    .map((other) => ({ other, difference: rate * (counts[other] - counts[unit]) }))
    .filter(({ difference }) => Math.abs(difference) >= 0.005)
    .map(({ other, difference }) =>
      "Có nguy cơ sai sót – " + (entry.code === "BK" ? "BK" : name) +
      ": Nếu nhầm " + unit + " thành " + other +
      ", giá vốn sẽ chênh lệch " + money(Math.abs(difference)) + ".");
}

function effectiveMarkup(raw, fallback) {
  return raw === "" || raw == null ? fallback : Number(raw);
}

function configureUnitSelect(row, preferRecommended = false) {
  const entry = feeByName.get(normalizeFeeName(row.querySelector(".name").value));
  const rule = unitRule(entry, $("shipmentType").value);
  const select = row.querySelector(".unit");
  const previous = select.value;
  const selected = preferRecommended ? rule?.D[0] || "" : previous;
  select.value = selected;
  if (previous !== selected) {
    row.querySelector(".rate").value = "";
    row.querySelector(".unit-reason").value = "";
    row.querySelector(".unit-count").value = "";
    row.querySelector(".unit-label").value = "";
  }
  row.querySelector(".rate").placeholder = "Giá";
  return previous !== selected;
}

function showRateUnitReminder(activeRow) {
  for (const row of $("fees").rows) {
    const reminder = row.querySelector(".rate-unit-reminder");
    const name = row.querySelector(".name").value.trim();
    const entry = feeByName.get(normalizeFeeName(name));
    const rule = unitRule(entry, $("shipmentType").value);
    reminder.hidden = row !== activeRow || (rule?.D.length ?? 0) < 2;
    if (reminder.hidden) continue;
    const unit = row.querySelector(".unit").value;
    const prefix = unit ? "Đang chọn " + unit + ". " : "";
    reminder.textContent = prefix + "Khoản phí " + name + " có thể tính theo " +
      rule.D.join(" hoặc ") + ". Vui lòng kiểm tra lại.";
  }
}

const feeGroups = [
  ["ocean", "Ocean Freight – Cước biển"],
  ["origin", "Origin Local Charges – Phí đầu xuất"],
  ["destination", "Destination Local Charges – Phí đầu nhập"],
  ["inland", "Inland Transportation – Vận chuyển nội địa"],
  ["customs", "Customs Clearance – Hải quan"],
  ["other", "Other Charges – Phí khác"],
];
function suggestedGroup(name) {
  const code = feeByName.get(normalizeFeeName(name))?.code || "";
  if (["OF", "BAF", "BK", "CAF", "LSS", "EBS", "PSS", "WRS", "GRI"].includes(code))
    return "ocean";
  if (
    /^(DTHC|DO|DDOC|DHAND|DCUS|DTRUCK|UNSTUFF|EMPTY_RET|DEPOT|DINSP|IMP_LIC|QUAR)$/.test(
      code,
    )
  )
    return "destination";
  if (/^(OTRUCK|DTRUCK|WAIT|TOLL)$/.test(code)) return "inland";
  if (/^(OCUS|DCUS|EXP_LIC|IMP_LIC)$/.test(code)) return "customs";
  if (
    /^(BKG|SEAL|OTHC|BL|ODOC|VGM|OHAND|TLX|CO|FUM|PHYTO|OINSP|STUFF|LIFT|EDI|INFRA|SI)$/.test(
      code,
    ) ||
    normalizeFeeName(name) === "thc"
  )
    return "origin";
  return "other";
}

// Fee rows
// Khi người dùng chọn tên phí có trong danh mục, chọn đơn vị gợi ý đầu tiên.
// Nếu đơn vị thay đổi, xóa đơn giá cũ vì giá/CONT và giá/RT không tương đương.
function selectSuggestedUnit(row) {
  row.querySelector(".rate").value = "";
  if (row.markupControl) row.markupControl.value = "";
  row.markupValue = "";
  row.querySelector(".unit-reason").value = "";
  row.querySelector(".unit-count").value = "";
  row.querySelector(".unit-label").value = "";
  configureUnitSelect(row, true);
}

// Ô trống hiện toàn bộ tên phí; khi gõ thì chỉ hiện các tên khớp.
const feeSuggestionPopup = document.createElement("div");
feeSuggestionPopup.className = "fee-suggestion-popup";
feeSuggestionPopup.setAttribute("role", "listbox");
feeSuggestionPopup.hidden = true;
document.body.append(feeSuggestionPopup);
let feeSuggestionInput = null;
let feeSuggestionMatches = [];
let feeSuggestionIndex = -1;
let feeSuggestionPointerInside = false;
let suppressFeeSuggestionFocus = false;

feeSuggestionPopup.addEventListener("pointerdown", (event) => {
  feeSuggestionPointerInside = true;
  if (event.pointerType === "mouse") event.preventDefault();
});
feeSuggestionPopup.addEventListener("pointerup", () => {
  setTimeout(() => { feeSuggestionPointerInside = false; }, 0);
});
feeSuggestionPopup.addEventListener("pointercancel", () => {
  feeSuggestionPointerInside = false;
});
document.addEventListener("pointerdown", (event) => {
  if (!feeSuggestionPopup.hidden &&
    !feeSuggestionPopup.contains(event.target) &&
    event.target !== feeSuggestionInput) hideFeeSuggestions();
});

function hideFeeSuggestions() {
  if (feeSuggestionInput) feeSuggestionInput.setAttribute("aria-expanded", "false");
  feeSuggestionInput = null;
  feeSuggestionMatches = [];
  feeSuggestionIndex = -1;
  feeSuggestionPointerInside = false;
  feeSuggestionPopup.hidden = true;
  feeSuggestionPopup.replaceChildren();
}

function chooseFeeSuggestion(index) {
  const input = feeSuggestionInput;
  const match = feeSuggestionMatches[index];
  if (!input || !match) return;
  input.value = match[1];
  hideFeeSuggestions();
  selectSuggestedUnit(input.closest("tr"));
  calculate();
  suppressFeeSuggestionFocus = true;
  input.focus();
  suppressFeeSuggestionFocus = false;
}

function showFeeSuggestions(input) {
  const query = normalizeFeeName(input.value);
  feeSuggestionMatches = feeCatalog.filter(([code, name]) =>
    feeUnitRules[code] &&
    (!query || normalizeFeeName(name).includes(query) || normalizeFeeName(code).includes(query))
  );
  if (!feeSuggestionMatches.length) {
    hideFeeSuggestions();
    return;
  }
  feeSuggestionInput = input;
  feeSuggestionIndex = -1;
  feeSuggestionPopup.replaceChildren();
  feeSuggestionMatches.forEach(([, name], index) => {
    const option = document.createElement("button");
    option.type = "button";
    option.setAttribute("role", "option");
    option.textContent = name;
    option.addEventListener("click", () => chooseFeeSuggestion(index));
    feeSuggestionPopup.append(option);
  });
  const rect = input.getBoundingClientRect();
  feeSuggestionPopup.hidden = false;
  feeSuggestionPopup.style.width = Math.max(rect.width, 220) + "px";
  feeSuggestionPopup.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - feeSuggestionPopup.offsetWidth - 8)) + "px";
  feeSuggestionPopup.style.top = (rect.bottom + feeSuggestionPopup.offsetHeight > window.innerHeight
    ? Math.max(8, rect.top - feeSuggestionPopup.offsetHeight)
    : rect.bottom) + "px";
  input.setAttribute("aria-expanded", "true");
}

function moveFeeSuggestion(direction) {
  const options = Array.from(feeSuggestionPopup.children);
  feeSuggestionIndex = feeSuggestionIndex < 0
    ? (direction > 0 ? 0 : options.length - 1)
    : (feeSuggestionIndex + direction + options.length) % options.length;
  options.forEach((option, index) => {
    option.classList.toggle("active", index === feeSuggestionIndex);
    option.setAttribute("aria-selected", String(index === feeSuggestionIndex));
  });
  options[feeSuggestionIndex].scrollIntoView({ block: "nearest" });
}

function addFeeRow(data = ["", "", ""]) {
  const row = document.createElement("tr");
  row.innerHTML = `
    <td><span class="fee-name-caption">Khoản phí</span>
      <input class="name" type="text" autocomplete="off"
      role="combobox" aria-autocomplete="list" aria-expanded="false" aria-label="Khoản phí">
      <label class="fee-vat-wrap" hidden>Thuế suất VAT (%) <input class="fee-vat" type="number" min="0" max="100" step="0.01" placeholder="Nhập theo hóa đơn"></label></td>
    <td><input class="rate" type="number" min="0" step="0.01" aria-label="Đơn giá USD"></td>
    <td>
      <span class="fee-unit-caption">Đơn vị</span>
      <select class="unit" aria-label="Đơn vị">
        <option value="">Chọn</option>
        <option>CONT</option>
        <option>TEU</option>
        <option>BL</option>
        <option>SHIPMENT</option>
        <option>CBM</option>
        <option>KG</option>
        <option>RT</option>
        <option>W/M</option>
        <option>SET</option>
        <option>DOC</option>
        <option>TRIP</option>
        <option>PALLET</option>
        <option>CONT/DAY</option>
        <option>CBM/DAY</option>
        <option>PALLET/DAY</option>
        <option>BL/EVENT</option>
        <option>BOOKING</option>
        <option>BOOKING/EVENT</option>
        <option>VEHICLE/HOUR</option>
        <option>PERSON/HOUR</option>
        <option>HOUR</option>
        <option>SEND</option>
        <option>TRANSACTION</option>
        <option>PACKAGE</option>
        <option>LABEL</option>
        <option value="PERCENT">%</option>
        <option>OTHER</option>
      </select>
      <small class="unit-feedback"></small>
      <input class="unit-reason" type="text" hidden
        placeholder="Lý do theo báo giá gốc" aria-label="Lý do dùng đơn vị cân nhắc">
      <label class="unit-label-wrap" hidden>Đơn vị cụ thể
        <input class="unit-label" type="text" placeholder="Ví dụ: pallet" aria-label="Đơn vị cụ thể">
      </label>
      <label class="unit-count-wrap" hidden><span class="unit-count-caption">Số lượng tính phí</span>
        <input class="unit-count" type="number" min="0.001" step="any" placeholder="Nhập số lượng" aria-label="Số lượng tính phí">
      </label>
    </td>
    <td class="amount"></td>
    <td><button class="remove" type="button" aria-label="Xóa khoản phí">×</button></td>
    <td class="rate-unit-reminder" role="note" hidden></td>
  `;

  row.querySelector(".name").value = data[0];
  row.querySelector(".rate").value = data[1];
  row.querySelector(".unit").value =
    data[2] === "HBL" || data[2] === "MBL" ? "BL" : data[2];
  row.querySelector(".unit-reason").value = data[3] || "";
  row.querySelector(".unit-label").value = data[5] || "";
  row.querySelector(".unit-count").value = data[6] || "";
  row.querySelector(".fee-vat").value = data[7] || "";
  row.markupValue = data[8] ?? "";
  configureUnitSelect(row);
  row.querySelector(".rate").addEventListener("focus", () => showRateUnitReminder(row));
  row.querySelector(".rate").addEventListener("blur", () => showRateUnitReminder(null));
  const nameInput = row.querySelector(".name");
  nameInput.addEventListener("input", (event) => {
    selectSuggestedUnit(row);
    calculate();
    showFeeSuggestions(nameInput);
    event.stopPropagation();
  });
  nameInput.addEventListener("focus", () => {
    if (!suppressFeeSuggestionFocus) showFeeSuggestions(nameInput);
  });
  nameInput.addEventListener("click", () => showFeeSuggestions(nameInput));
  nameInput.addEventListener("keydown", (event) => {
    if (feeSuggestionInput !== nameInput || feeSuggestionPopup.hidden) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFeeSuggestion(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      chooseFeeSuggestion(feeSuggestionIndex < 0 ? 0 : feeSuggestionIndex);
    } else if (event.key === "Escape") {
      hideFeeSuggestions();
    }
  });
  nameInput.addEventListener("blur", () => {
    if (!feeSuggestionPointerInside) hideFeeSuggestions();
  });
  row.querySelector(".unit").addEventListener("change", () => {
    row.querySelector(".rate").value = "";
    row.querySelector(".unit-reason").value = "";
    row.querySelector(".unit-label").value = "";
    row.querySelector(".unit-count").value = "";
    row.querySelector(".rate").placeholder = "Giá";
  });
  row.querySelector(".remove").addEventListener("click", () => {
    row.remove();
    calculate();
  });

  $("fees").append(row);
}

function readFeeRows() {
  return Array.from($("fees").rows, (row) => {
    const fee = [
      row.querySelector(".name").value,
      row.querySelector(".rate").value,
      row.querySelector(".unit").value,
      row.querySelector(".unit-reason").value,
    ];
    fee[5] = row.querySelector(".unit-label").value;
    fee[6] = row.querySelector(".unit-count").value;
    fee[7] = row.querySelector(".fee-vat").value;
    fee[8] = row.markupControl?.value ?? row.markupValue ?? "";
    return fee;
  });
}

function syncMarkupEditors() {
  const rows = Array.from($("fees").rows);
  const list = $("markup-editors");
  const editors = Array.from(list.children);
  if (editors.length !== rows.length || editors.some((editor, index) => editor.feeRow !== rows[index])) {
    list.replaceChildren();
    rows.forEach((row) => {
      const label = document.createElement("label");
      label.className = "fee-markup-editor";
      label.feeRow = row;
      const name = document.createElement("span");
      name.className = "fee-markup-name";
      const input = document.createElement("input");
      input.className = "fee-markup";
      input.type = "number";
      input.min = "0";
      input.max = "100";
      input.step = "0.01";
      input.placeholder = "Chung";
      input.value = row.markupControl?.value ?? row.markupValue ?? "";
      input.addEventListener("input", () => { row.markupValue = input.value; });
      row.markupControl = input;
      label.append(name, input);
      list.append(label);
    });
  }
  rows.forEach((row, index) => {
    const name = row.querySelector(".name").value.trim() || "Khoản phí chưa đặt tên";
    const input = row.markupControl;
    list.children[index].querySelector(".fee-markup-name").textContent = `${index + 1}. ${name} (%)`;
    input.setAttribute("aria-label", `Markup riêng cho ${name}`);
  });
  const count = rows.filter((row) => row.markupControl.value !== "").length;
  $("markup-overrides-summary").textContent = count
    ? `Markup riêng theo khoản phí (${count})`
    : "Markup riêng theo khoản phí";
}

function changeShipmentType() {
  const selectedType = $("shipmentType").value;
  if (selectedType === previousShipmentType) return;
  feeRowsByMode[previousShipmentType] = readFeeRows();
  const nextRows =
    feeRowsByMode[selectedType] ??
    (selectedType === "LCL" ? defaultLclFees : defaultFees);
  $("fees").replaceChildren();
  nextRows.forEach(addFeeRow);
  previousShipmentType = selectedType;
}

// Pricing and validation
// Quy đổi FCL: container 20 feet = 1 TEU, 40 feet = 2 TEU.
// 45HC dùng hệ số do người dùng nhập theo quy định của hãng tàu.
function getTeuFactor(type, factor45) {
  if (type === "45HC") {
    return factor45.trim() === "" ? NaN : Number(factor45);
  }
  if (type.startsWith("20")) return 1;
  if (type.startsWith("40")) return 2;
  return NaN;
}

// Minh họa thuật toán quy đổi đơn vị đối với hàng LCL.
// MT = KG / 1.000; RT (W/M) = max(CBM, MT).
// Chỉ trả kết quả khi cả thể tích và trọng lượng hợp lệ.
function lclMeasurements(cbmRaw, kgRaw) {
  const cbm = cbmRaw === "" ? NaN : Number(cbmRaw);
  const kg = kgRaw === "" ? NaN : Number(kgRaw);
  const mt = Number.isFinite(kg) && kg > 0 ? kg / 1000 : NaN;
  const wm =
    Number.isFinite(cbm) && cbm > 0 && Number.isFinite(mt)
      ? Number(Math.max(cbm, mt).toFixed(3))
      : NaN;
  return { mt, wm };
}

function calculate() {
  syncMarkupEditors();
  const isLcl = $("shipmentType").value === "LCL";
  $("cbm").required = isLcl;
  $("kg").required = isLcl;
  $("quoteValidUntil").required = $("validityType").value === "date";
  for (const id of ["cbm", "kg", "quoteValidUntil"]) {
    $(id).closest("label").classList.toggle("required-field", $(id).required);
  }
  $("fcl-fields").hidden = isLcl;
  $("extra-containers").hidden = isLcl;
  $("add-container").hidden = isLcl;
  $("lcl-fields").hidden = !isLcl;
  $("teu-summary").hidden = isLcl;
  $("sale-validity-date").hidden = $("validityType").value !== "date";
  const containers = containerLines();
  const totals = containerTotals(containers, $("teuFactor45").value);
  const quantity = totals.CONT;
  const billCount = Number($("bl").value);
  const shipmentCount = Number($("shipment").value);
  if (
    !Number.isSafeInteger(shipmentCount) ||
    shipmentCount < 1 ||
    (billCount && (!Number.isSafeInteger(billCount) || billCount < 0))
  ) {
    $("shipment-extra").open = true;
  }
  const lcl = lclMeasurements($("cbm").value, $("kg").value);
  $("mt").textContent = Number.isFinite(lcl.mt) ? lcl.mt.toFixed(3) : "—";
  $("wm").textContent = Number.isFinite(lcl.wm)
    ? lcl.wm.toFixed(3) + " RT"
    : "—";
  $("teu-factor-field").hidden =
    isLcl || !containers.some((line) => line.type === "45HC");
  // Số lượng dùng để tính từng khoản phí theo đơn vị người dùng đã chọn.
  // FCL dùng CONT/TEU; LCL dùng RT hoặc W/M từ phép quy đổi ở trên.
  const counts = {
    CONT: isLcl ? NaN : quantity,
    TEU: isLcl ? NaN : totals.TEU,
    BL: billCount,
    SHIPMENT: shipmentCount,
    CBM: $("cbm").value === "" ? NaN : Number($("cbm").value),
    KG: $("kg").value === "" ? NaN : Number($("kg").value),
    "W/M": isLcl ? lcl.wm : NaN,
    RT: isLcl ? lcl.wm : NaN,
  };

  const errors = [];
  const warnings = [];
  const unitRiskWarnings = [];
  const items = [];
  let cost = 0;

  if (
    !Number.isSafeInteger(shipmentCount) ||
    shipmentCount < 1 ||
    (billCount && (!Number.isSafeInteger(billCount) || billCount < 0)) ||
    (!isLcl &&
      containers.some(
        (line) =>
          line.qty === "" ||
          !Number.isSafeInteger(Number(line.qty)) ||
          Number(line.qty) < 1,
      ))
  ) {
    errors.push("Kiểm tra số container, vận đơn và lô hàng.");
  }
  if (
    !isLcl &&
    containers.some((line) => {
      const factor = getTeuFactor(line.type, $("teuFactor45").value);
      return !Number.isFinite(factor) || factor <= 0;
    })
  ) {
    errors.push(
      containers.some((line) => line.type === "45HC")
        ? "Nhập hệ số TEU cho 45HC theo quy định của hãng tàu."
        : "Loại container chưa có quy tắc quy đổi TEU.",
    );
  }
  if (
    !isLcl &&
    new Set(containers.map((line) => line.type)).size !== containers.length
  ) {
    errors.push(
      "Mỗi loại container chỉ nhập một dòng; hãy gộp số lượng cùng loại.",
    );
  }
  $("teu").textContent = errors.length
    ? "—"
    : counts.TEU.toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + " TEU";
  if (
    isLcl &&
    (!Number.isFinite(counts.CBM) ||
      counts.CBM <= 0 ||
      !Number.isFinite(counts.KG) ||
      counts.KG <= 0)
  ) {
    warnings.push(
      "Hàng lẻ: nhập thể tích và trọng lượng thực tế trước khi chào giá.",
    );
  }
  for (const id of ["packages"]) {
    const input = $(id);
    if (
      input.value !== "" &&
      (!Number.isSafeInteger(Number(input.value)) || Number(input.value) < 1)
    )
      errors.push(
        "Kiểm tra " + input.closest("label").textContent.trim() + ".",
      );
  }
  for (const id of ["cbm", "kg"]) {
    const input = $(id);
    if (
      input.value !== "" &&
      (!Number.isFinite(Number(input.value)) || Number(input.value) <= 0)
    )
      errors.push(
        "Kiểm tra " + input.closest("label").textContent.trim() + ".",
      );
  }
  const vatMode = $("vatMode").value;
  const markup = Number($("markup").value);
  let profit = 0;

  for (const row of $("fees").rows) {
    const name = row.querySelector(".name").value.trim();
    const rawRate = row.querySelector(".rate").value;
    const rate = Number(rawRate);
    const unitSelect = row.querySelector(".unit");
    const unit = unitSelect.value;
    const entry = feeByName.get(normalizeFeeName(name));
    const rule = unitRule(entry, $("shipmentType").value);
    const grade = unitGrade(entry, $("shipmentType").value, unit);
    const feedback = row.querySelector(".unit-feedback");
    const reasonInput = row.querySelector(".unit-reason");
    const reason = reasonInput.value.trim();
    const manualCount = needsManualCount(unit, $("shipmentType").value);
    const countInput = row.querySelector(".unit-count");
    const unitLabel = row.querySelector(".unit-label").value.trim();
    const count = manualCount && countInput.value !== ""
      ? Number(countInput.value) : manualCount ? NaN : counts[unit];
    const group = suggestedGroup(name);
    const vatRaw = row.querySelector(".fee-vat").value;
    const vatRate = vatRaw === "" ? null : Number(vatRaw);
    const markupInput = row.markupControl;
    const markupRaw = markupInput.value;
    const lineMarkup = effectiveMarkup(markupRaw, markup);
    const validMarkup = !markupInput.validity.badInput &&
      Number.isFinite(lineMarkup) && lineMarkup >= 0 && lineMarkup <= 100;
    markupInput.setAttribute("aria-invalid", String(!validMarkup));
    if (!validMarkup) {
      errors.push(name + ": Markup riêng phải từ 0% đến 100%.");
    }
    row.querySelector(".fee-vat-wrap").hidden = vatMode !== "per-charge";
    reasonInput.hidden = grade !== "C";
    row.querySelector(".unit-count-wrap").hidden = !manualCount;
    row.querySelector(".unit-count-caption").textContent = unit === "PERCENT"
      ? "Giá trị làm căn cứ (USD)"
      : unit === "CONT/DAY" ? "Tổng số container × ngày"
      : unit === "CBM/DAY" ? "Tổng số CBM × ngày"
      : unit === "PALLET/DAY" ? "Tổng số pallet × ngày"
      : "Số lượng tính phí (" + unit + ")";
    countInput.placeholder = unit === "PERCENT" ? "Nhập số tiền USD" : "Nhập số lượng";
    countInput.setAttribute("aria-label", unit === "PERCENT"
      ? "Giá trị làm căn cứ tính phần trăm (USD)" : "Số lượng tính phí theo " + unit);
    row.querySelector(".rate").placeholder = unit === "PERCENT" ? "Tỷ lệ %" : "Giá";
    row.querySelector(".rate").setAttribute("aria-label", unit === "PERCENT" ? "Tỷ lệ phần trăm" : "Đơn giá USD");
    row.querySelector(".unit-label-wrap").hidden = unit !== "OTHER";
    const suggestion = rule?.D.length
      ? "Đơn vị gợi ý: " + rule.D.join(" hoặc ") + "."
      : rule?.C.length
        ? "Có thể chọn " + rule.C.join(", ") + " nếu có lý do."
        : "";
    feedback.textContent = !name ? ""
      : !entry || !rule
      ? "Khoản phí chưa có quy tắc đơn vị; cần bổ sung vào ma trận."
      : !unit ? suggestion
      : grade === "X" ? "Đơn vị không phù hợp. " + suggestion
      : grade === "C" ? "Đơn vị cân nhắc: nhập lý do theo báo giá gốc."
      : "";
    unitSelect.setAttribute("aria-invalid", String(Boolean(name) && (grade === "X" || !unit)));
    const { valid, amount } = evaluateFeeAmount({
      name, rawRate, count, grade, reason, unit, unitLabel,
    });
    // Thành tiền mỗi dòng = đơn giá x số lượng theo đơn vị tương ứng.

    if (!valid) {
      errors.push(
        "Kiểm tra tên, đơn giá, đơn vị và số lượng tính phí của tất cả khoản phí.",
      );
    }
    if (name && grade === "X") errors.push(
      name + ": Không phù hợp – đơn vị " + unit + " không áp dụng cho " +
      $("shipmentType").value + ". Không tính khoản phí này và chưa thể xuất báo giá.");
    if (!unit && rule) {
      errors.push(name + ": cần chọn đơn vị tính phí.");
    }
    if (grade === "C" && !reason) errors.push(name + ": cần lý do cho đơn vị " + unit + ".");
    if (unit === "OTHER" && (!unitLabel || /[%％]|percent|phần trăm/i.test(unitLabel))) {
      errors.push(name + ": OTHER cần tên đơn vị cụ thể, không dùng cho phí theo tỷ lệ %.");
    }
    if (manualCount && (!Number.isFinite(count) || count <= 0)) {
      errors.push(name + (unit === "PERCENT"
        ? ": nhập giá trị làm căn cứ (USD) cho tỷ lệ %."
        : ": nhập số lượng tính phí cho đơn vị " + unit + "."));
    }
    if (grade === "C" && reason && valid) {
      warnings.push(name + ": dùng " + unit + " theo báo giá gốc (" + reason + ").");
    }
    if (
      vatMode === "per-charge" &&
      (vatRate === null ||
        !Number.isFinite(vatRate) ||
        vatRate < 0 ||
        vatRate > 100)
    ) {
      errors.push(name + ": nhập thuế suất VAT từ 0–100% theo chứng từ.");
    }

    const amountCell = row.querySelector(".amount");
    const needsLclMeasurements =
      isLcl &&
      ["RT", "W/M"].includes(unit) &&
      rawRate !== "" &&
      !Number.isFinite(lcl.wm);
    amountCell.textContent = valid
      ? money(amount)
      : needsLclMeasurements
        ? "Nhập CBM + KG"
        : "—";
    amountCell.title = needsLclMeasurements
      ? "Nhập thể tích (CBM) và trọng lượng (KG) trong phần Thông tin hàng lẻ LCL."
      : "";
    cost += amount ?? 0;
    if (valid && validMarkup) profit += amount * lineMarkup / 100;
    if (valid) unitRiskWarnings.push(...unitDifferenceWarnings(
      entry, name, rate, unit, rule, counts,
    ));
    items.push([name, rawRate, unit, reason, group, unitLabel, manualCount ? countInput.value : "", vatRaw, markupRaw]);
  }

  if (items.length === 0) {
    errors.push("Cần ít nhất một khoản phí.");
  }
  const today = new Date();
  today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
  const saleExpiry = $("quoteValidUntil").value;
  const isDateValidity = $("validityType").value === "date";
  if (isDateValidity && !saleExpiry)
    warnings.push("Chưa nhập hiệu lực giá bán để xuất trên PDF.");
  if (
    isDateValidity &&
    saleExpiry &&
    saleExpiry < today.toISOString().slice(0, 10)
  ) {
    errors.push("Hiệu lực giá bán đã qua; hãy cập nhật trước khi xuất PDF.");
  }
  if (
    !$("customer").value.trim() ||
    !$("pol").value.trim() ||
    !$("pod").value.trim() ||
    !$("commodity").value.trim()
  ) {
    warnings.push(
      "Bổ sung khách hàng, POL, POD và nhóm hàng trước khi gửi báo giá.",
    );
  }
  if (
    (!isLcl && $("mode").value === "CFS/CFS") ||
    (isLcl && $("mode").value === "CY/CY")
  ) {
    warnings.push(
      "Kiểm tra lại phương thức giao nhận với hình thức FCL/LCL đã chọn.",
    );
  }

  // Minh họa thuật toán thiết lập giá bán và xác định lợi nhuận.
  // Mỗi dòng dùng Markup riêng nếu có; dòng còn lại dùng mức chung.
  const baseSale = cost + profit;
  // Nếu VAT được nhập riêng cho từng khoản phí, cộng VAT sau giá bán trước thuế.
  const vat =
    vatMode === "per-charge"
      ? items.reduce((sum, item) => {
          const rawCount = item[6] === "" ? counts[item[2]] : Number(item[6]);
          const lineVat =
            (Number(item[1]) *
              rawCount /
              (item[2] === "PERCENT" ? 100 : 1) *
              (1 + effectiveMarkup(item[8], markup) / 100) *
              Number(item[7])) /
            100;
          return (
            sum +
            (Number.isFinite(lineVat) ? Math.round(lineVat * 100) / 100 : 0)
          );
        }, 0)
      : 0;
  const sale = baseSale + Math.round(vat * 100) / 100;
  const display = (value) => (errors.length ? "—" : money(value));

  if (document.activeElement !== $("markup-number")) {
    $("markup-number").value = markup;
  }
  $("cost").textContent = display(cost);
  $("profit").textContent = display(profit);
  $("sale").textContent = display(sale);
  // Margin là lợi nhuận gộp / giá bán, khác với markup = lợi nhuận / giá vốn.
  $("margin").textContent =
    errors.length || sale === 0
      ? "—"
      : ((profit / sale) * 100).toFixed(2) + "%";
  $("average").textContent =
    errors.length || isLcl
      ? "—"
      : "Bình quân " + money(sale / quantity) + "/CONT";
  $("preview-code").textContent = activeQuoteCode || "Cấp khi lưu/in";
  updateQuoteDatePreview();

  // Đặt cảnh báo chênh lệch sau các lưu ý khác để nó nằm cuối mục 02.
  warnings.push(...unitRiskWarnings);
  $("warnings").replaceChildren();
  for (const message of new Set(errors)) {
    showWarning(message, true);
  }
  for (const message of warnings) {
    showWarning(message, false);
  }

  current = errors.length
    ? null
    : {
        values: {
          ...Object.fromEntries(fields.map((field) => [field, $(field).value])),
          containers,
        },
        showQuoteTotal: $("showQuoteTotal").checked,
        items,
        sale,
        baseSale,
        vat: Math.round(vat * 100) / 100,
        cost,
        profit,
      };

  for (const id of ["copy", "print", "save"]) {
    $(id).disabled = !current;
  }
}

function showWarning(message, isError) {
  const element = document.createElement("div");
  element.className = isError ? "error" : "";
  element.textContent = message;
  $("warnings").append(element);
}

function clearSalesContactError(fieldId) {
  const errorId =
    fieldId === "salesPhone" ? "sales-phone-error" : "sales-email-error";
  $(errorId).hidden = true;
  $(fieldId).setAttribute("aria-invalid", "false");
  if ($("salesPhone").value.trim() || $("salesEmail").value.trim()) {
    const otherId = fieldId === "salesPhone" ? "salesEmail" : "salesPhone";
    if (!$(otherId).value.trim()) {
      $(otherId).setAttribute("aria-invalid", "false");
    }
  }
}

function validateSalesContact(fieldId = null) {
  const phone = $("salesPhone");
  const email = $("salesEmail");
  const phoneInvalid =
    Boolean(phone.value.trim()) && !/^[0-9]{10}$/.test(phone.value);
  const emailInvalid = Boolean(email.value.trim()) && !email.checkValidity();
  if (!fieldId || fieldId === "salesPhone") {
    $("sales-phone-error").hidden = !phoneInvalid;
    phone.setAttribute("aria-invalid", String(phoneInvalid));
  }
  if (!fieldId || fieldId === "salesEmail") {
    $("sales-email-error").hidden = !emailInvalid;
    email.setAttribute("aria-invalid", String(emailInvalid));
  }
  return { phoneInvalid, emailInvalid };
}

function validateRequiredForQuote() {
  const required = [
    ["customer", "khách hàng"],
    ["carrier", "hãng tàu"],
    ["pol", "cảng đi (POL)"],
    ["pod", "cảng đến (POD)"],
    ["commodity", "nhóm hàng hóa"],
    ["salesName", "tên nhân viên Sales"],
  ];
  if ($("validityType").value === "date")
    required.push(["quoteValidUntil", "hiệu lực giá bán"]);
  if ($("shipmentType").value === "LCL") {
    required.push(["cbm", "thể tích CBM"], ["kg", "trọng lượng KG"]);
  }
  const missing = [];
  let firstInvalid = null;
  for (const [id, label] of required) {
    const field = $(id);
    const invalid = !field.value.trim() || !field.checkValidity();
    field.setAttribute("aria-invalid", String(invalid));
    if (invalid) {
      missing.push(label);
      firstInvalid ||= field;
    }
  }
  const contactMissing =
    !$("salesPhone").value.trim() && !$("salesEmail").value.trim();
  const { phoneInvalid, emailInvalid } = validateSalesContact();
  if (contactMissing) {
    $("salesPhone").setAttribute("aria-invalid", "true");
    $("salesEmail").setAttribute("aria-invalid", "true");
    missing.push("điện thoại hoặc email Sales");
    firstInvalid ||= $("salesPhone");
  }
  if (phoneInvalid) {
    missing.push("số điện thoại Sales gồm đúng 10 chữ số");
    firstInvalid ||= $("salesPhone");
  }
  if (emailInvalid) {
    missing.push("email Sales hợp lệ");
    firstInvalid ||= $("salesEmail");
  }
  if (missing.length) {
    $("status").textContent = "Cần bổ sung: " + missing.join(", ") + ".";
    firstInvalid.scrollIntoView({ behavior: "smooth", block: "center" });
    firstInvalid.focus({ preventScroll: true });
    return false;
  }
  return true;
}

// Quote text and browser history
function quoteText() {
  const values = current.values;
  return [
    "U&I LOGISTICS – SEA FREIGHT",
    "BÁO GIÁ DỊCH VỤ VẬN TẢI BIỂN (BẢN MẪU)",
    "Khách hàng: " + (values.customer || "Chưa nhập"),
    "Hãng tàu: " + (values.carrier || "Chưa nhập"),
    "POL: " +
      (values.pol || "Chưa nhập") +
      " | POD: " +
      (values.pod || "Chưa nhập"),
    "Incoterms: " + values.term,
    "Commodity: " + values.commodity,
    "Giao nhận: " + values.mode + " | T/T: " + (values.transitTime || "TBA"),
    "Hình thức: " + values.shipmentType,
    "Số lượng: " +
      (values.shipmentType === "LCL"
        ? [
            values.cbm + " CBM",
            values.kg + " KG",
            lclMeasurements(values.cbm, values.kg).mt.toFixed(3) + " MT",
            lclMeasurements(values.cbm, values.kg).wm.toFixed(3) + " RT",
          ].join(" | ")
        : containerLinesFromValues(values)
            .map((line) => line.qty + " x " + line.type)
            .join(" + ")),
    ...(current.showQuoteTotal === false
      ? []
      : ["Tổng giá chào bán: " + money(current.sale)]),
    ...(values.shipmentType === "LCL"
      ? []
      : [
          "Bình quân: " +
            money(
              current.sale /
                containerTotals(
                  containerLinesFromValues(values),
                  values.teuFactor45 || "",
                ).CONT,
            ) +
            "/CONT",
        ]),
    "Hiệu lực báo giá: " +
      (values.validityType === "notice"
        ? "Cho đến khi có thông báo mới"
        : values.quoteValidUntil || "Chưa xác nhận"),
    "VAT: " +
      ({
        excluded: "Chưa bao gồm",
        included: "Đã bao gồm",
        "per-charge": "Theo từng khoản phí",
      }[values.vatMode] || "Chưa bao gồm"),
    "Ghi chú chung: " + (values.notes || "Không có"),
    "Tên nhân viên: " + (values.salesName || "Chưa nhập"),
    ...(values.salesRole ? ["Chức danh: " + values.salesRole] : []),
    ...(values.salesPhone ? ["Điện thoại: " + values.salesPhone] : []),
    ...(values.salesEmail ? ["Email: " + values.salesEmail] : []),
    "Văn phòng: Số 158 Ngô Gia Tự, phường Thủ Dầu Một, Thành phố Hồ Chí Minh, Việt Nam.",
    "www.unilogistics.vn",
  ].join("\n");
}

function sellingLineItems() {
  const values = current.values;
  const totals = containerTotals(
    containerLinesFromValues(values),
    values.teuFactor45 || "",
  );
  const isLcl = values.shipmentType === "LCL";
  const lcl = lclMeasurements(values.cbm, values.kg);
  const counts = {
    CONT: isLcl ? NaN : totals.CONT,
    TEU: isLcl ? NaN : totals.TEU,
    BL: Number(values.bl),
    SHIPMENT: Number(values.shipment),
    CBM: Number(values.cbm),
    KG: Number(values.kg),
    "W/M": isLcl ? lcl.wm : NaN,
    RT: isLcl ? lcl.wm : NaN,
  };
  const lines = current.items.map(([name, rate, unit, , , unitLabel, manualCount, vatRaw, markupRaw]) => {
    const quantity = manualCount === "" ? counts[unit] : Number(manualCount);
    const multiplier = 1 + effectiveMarkup(markupRaw, Number(values.markup)) / 100;
    return {
      name,
      unit: unit === "OTHER" ? unitLabel : unit === "PERCENT" ? "USD cơ sở" : unit,
      group: suggestedGroup(name),
      vatRate: vatRaw == null || vatRaw === "" ? null : Number(vatRaw),
      quantity,
      unitRate: Number(rate) * multiplier / (unit === "PERCENT" ? 100 : 1),
      rateDisplay: unit === "PERCENT"
        ? (Number(rate) * multiplier).toLocaleString("en-US", {
            minimumFractionDigits: 2, maximumFractionDigits: 4,
          }) + "%"
        : null,
      exactCents: Number(rate) * quantity * multiplier *
        (unit === "PERCENT" ? 1 : 100),
    };
  });

  // Distribute rounding cents so printed rows add up to the displayed total.
  const cents = lines.map((line) => Math.floor(line.exactCents));
  const totalCents = Math.round((current.baseSale ?? current.sale) * 100);
  const remaining = totalCents - cents.reduce((sum, amount) => sum + amount, 0);
  const order = lines
    .map((_, index) => index)
    .sort((a, b) => (lines[b].exactCents % 1) - (lines[a].exactCents % 1));
  for (let index = 0; index < remaining; index++) {
    cents[order[index % order.length]]++;
  }

  return lines.map((line, index) => ({
    ...line,
    amount: cents[index] / 100,
  }));
}

function renderPrintLanguage(language) {
  const labels = {
    "quote-customer": ["Khách hàng", "Customer"],
    "quote-carrier": ["Hãng tàu", "Carrier"],
    "quote-pol": ["Cảng đi (POL)", "Port of loading (POL)"],
    "quote-pod": ["Cảng đến (POD)", "Port of discharge (POD)"],
    "quote-term": ["Incoterms", "Incoterms"],
    "quote-commodity": ["Hàng hóa", "Commodity"],
    "quote-mode": ["Giao nhận", "Mode"],
    "quote-transit": ["Thời gian vận chuyển", "Transit time"],
    "quote-shipment-type": ["Hình thức", "Shipment type"],
    "quote-container": ["Container", "Container"],
    "quote-teu": ["Tổng TEU", "Total TEU"],
    "quote-lcl": ["Hàng lẻ", "LCL cargo"],
    "quote-bl": ["Số vận đơn", "Bills of lading"],
    "quote-shipment": ["Số lô hàng", "Shipments"],
    "quote-valid-until": ["Hiệu lực báo giá", "Valid until"],
  };
  const translate = ([vi, en]) =>
    language === "vi"
      ? vi
      : language === "en"
        ? en
        : vi + (vi === en ? "" : " / " + en);
  for (const [id, pair] of Object.entries(labels)) {
    $(id).previousElementSibling.textContent = translate(pair);
  }
  document.querySelector(".quote-title h2").textContent = translate([
    "BÁO GIÁ DỊCH VỤ VẬN TẢI BIỂN",
    "OCEAN OUTBOUND QUOTATION",
  ]);
  document.querySelector(".quote-title p").hidden = language !== "bilingual";
  document.querySelectorAll(".quote-section-title")[0].textContent = translate([
    "THÔNG TIN LÔ HÀNG",
    "SHIPMENT INFORMATION",
  ]);
  document.querySelectorAll(".quote-section-title")[1].textContent = translate([
    "CHI TIẾT CHI PHÍ",
    "CHARGES DETAILS",
  ]);
  const headers = [
    ["STT", "No."],
    ["Khoản phí", "Description"],
    ["Số lượng", "Qty"],
    ["Đơn vị", "Unit"],
    ["Đơn giá / tỷ lệ", "Unit rate / percentage"],
    ["Thành tiền (USD)", "Amount (USD)"],
  ];
  document.querySelectorAll(".quote-table thead th").forEach((th, index) => {
    th.textContent = translate(headers[index]);
  });
  $("quote-total").previousElementSibling.textContent = translate([
    "TỔNG GIÁ CHÀO BÁN",
    "TOTAL QUOTATION",
  ]);
  $("quote-vat-row").querySelector("th").textContent = translate([
    "VAT theo từng khoản phí",
    "VAT per charge",
  ]);
  document.querySelector(".quote-terms h3").textContent = translate([
    "Điều kiện và ghi chú",
    "Terms and conditions",
  ]);
  document.querySelector(".quote-thanks").textContent = translate([
    "Cảm ơn Quý khách hàng đã tin tưởng và tạo cơ hội để U&I Logistics được phục vụ.",
    "Thank you for the opportunity to serve you.",
  ]);
  document.querySelector(".quote-sales > span").textContent = translate([
    "Trân trọng,",
    "Best regards,",
  ]);
  for (const [id, pair] of Object.entries({
    "quote-sales-name-label": ["Tên", "Name"],
    "quote-sales-role-label": ["Chức danh", "Title"],
    "quote-sales-phone-label": ["Điện thoại", "Phone"],
    "quote-sales-email-label": ["Email", "Email"],
  })) {
    $(id).textContent = translate(pair) + ":";
  }
}

function renderPrintableQuote() {
  const values = current.values;
  const language = values.quoteLanguage || "bilingual";
  renderPrintLanguage(language);
  const isLcl = values.shipmentType === "LCL";
  const lcl = lclMeasurements(values.cbm, values.kg);
  const lines = containerLinesFromValues(values);
  const teu = containerTotals(lines, values.teuFactor45 || "").TEU;
  const show = (id, value) => {
    $(id).textContent = value || "—";
  };

  const exportDate = quoteDateToday();
  show("quote-date", exportDate);
  $("preview-date").textContent = exportDate;
  show("quote-code", activeQuoteCode || "Bản nháp");
  show("quote-customer", values.customer);
  show("quote-carrier", values.carrier);
  show("quote-pol", values.pol);
  show("quote-pod", values.pod);
  show("quote-term", values.term);
  show("quote-commodity", values.commodity);
  show("quote-mode", values.mode);
  show("quote-transit", values.transitTime || "TBA");
  show("quote-shipment-type", values.shipmentType || "FCL");
  $("quote-container").parentElement.hidden = isLcl;
  $("quote-teu").parentElement.hidden = isLcl;
  $("quote-lcl-details").hidden = !isLcl;
  show(
    "quote-container",
    lines.map((line) => line.qty + " × " + line.type).join(" + "),
  );
  show(
    "quote-lcl",
    [
      values.cbm && values.cbm + " CBM",
      values.kg && values.kg + " KG",
      Number.isFinite(lcl.mt) && lcl.mt.toFixed(3) + " MT",
      Number.isFinite(lcl.wm) && lcl.wm.toFixed(3) + " RT",
      values.packages && values.packages + " kiện",
    ]
      .filter(Boolean)
      .join(" · "),
  );
  show(
    "quote-teu",
    teu.toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + " TEU",
  );
  show("quote-bl", values.bl);
  show("quote-shipment", values.shipment);
  show(
    "quote-valid-until",
    values.validityType === "notice"
      ? language === "en"
        ? "Until further notice"
        : "Cho đến khi có thông báo mới"
      : values.quoteValidUntil
        ? new Date(values.quoteValidUntil + "T00:00:00").toLocaleDateString(
            "vi-VN",
          )
        : language === "en"
          ? "To be confirmed"
          : "Chưa xác nhận",
  );
  show("quote-sales-name", values.salesName);
  show("quote-sales-role", values.salesRole);
  show("quote-sales-phone", values.salesPhone);
  show("quote-sales-email", values.salesEmail);
  for (const [id, value] of [
    ["quote-sales-role", values.salesRole],
    ["quote-sales-phone", values.salesPhone],
    ["quote-sales-email", values.salesEmail],
  ]) {
    $(id).parentElement.hidden = !value;
  }
  show(
    "quote-notes",
    values.notes.trim() || (language === "en" ? "No additional remarks." : "Không có ghi chú bổ sung."),
  );
  show("quote-total", money(current.sale));
  const showTotal = current.showQuoteTotal !== false;
  $("quote-total").closest("tr").hidden = !showTotal;
  $("quote-vat-row").hidden = !showTotal || values.vatMode !== "per-charge";
  show("quote-vat-total", money(current.vat || 0));
  const vatTerms =
    values.vatMode === "included"
      ? [
          "Giá bằng USD, đã bao gồm VAT.",
          "Prices are in USD, VAT included.",
        ]
      : values.vatMode === "per-charge"
        ? [
            "Giá bằng USD; VAT tính theo thuế suất đã nhập cho từng khoản phí.",
            "Prices are in USD; VAT is calculated using each charge's entered rate.",
          ]
        : [
            "Giá bằng USD; chưa bao gồm VAT.",
            "Prices are in USD; VAT excluded.",
          ];
  show(
    "quote-vat-terms",
    language === "vi"
      ? vatTerms[0]
      : language === "en"
        ? vatTerms[1]
        : vatTerms.join(" / "),
  );

  $("quote-rows").replaceChildren();
  let lastGroup = "";
  sellingLineItems().forEach((line, index) => {
    if (line.group !== lastGroup) {
      const heading = document.createElement("tr");
      heading.className = "group-row";
      const cell = document.createElement("td");
      cell.colSpan = 6;
      const groupLabel =
        feeGroups.find(([key]) => key === line.group)?.[1] ||
        "Other Charges – Phí khác";
      const [enGroup, viGroup] = groupLabel.split(" – ");
      cell.textContent =
        language === "en"
          ? enGroup
          : language === "vi"
            ? viGroup || enGroup
            : groupLabel;
      heading.append(cell);
      $("quote-rows").append(heading);
      lastGroup = line.group;
    }
    const row = document.createElement("tr");
    const cells = [
      index + 1,
      line.name,
      line.quantity.toLocaleString("vi-VN", { maximumFractionDigits: 3 }),
      line.unit,
      line.rateDisplay || line.unitRate.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      }),
      line.amount.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    ];
    for (const [cellIndex, value] of cells.entries()) {
      const cell = document.createElement("td");
      cell.textContent = value;
      if (cellIndex === 1 && values.vatMode === "per-charge") {
        const small = document.createElement("small");
        small.className = "fee-print-note";
        small.textContent = "VAT " + line.vatRate + "%";
        cell.append(small);
      }
      row.append(cell);
    }
    $("quote-rows").append(row);
  });
}

function saveRecords() {
  try {
    localStorage.setItem("smart-quotation-v2", JSON.stringify(records));
    return true;
  } catch (error) {
    return false;
  }
}

function isValidBackupRecord(record) {
  return (
    record &&
    typeof record === "object" &&
    !Array.isArray(record) &&
    typeof record.code === "string" &&
    record.code.trim() !== "" &&
    typeof record.date === "string" &&
    !Number.isNaN(Date.parse(record.date)) &&
    record.values &&
    typeof record.values === "object" &&
    !Array.isArray(record.values) &&
    Array.isArray(record.items) &&
    record.items.every(
      (item) =>
        Array.isArray(item) &&
        item.length >= 3 &&
        typeof item[0] === "string" &&
        (typeof item[1] === "string" || typeof item[1] === "number") &&
        typeof item[2] === "string",
    ) &&
    typeof record.sale === "number" &&
    Number.isFinite(record.sale)
  );
}

function quoteNumberFromCode(code) {
  const match = /^QT-(?:\d{8}-)?(\d+)$/.exec(code);
  return match ? Number(match[1]) : 0;
}

// Minh họa chức năng xuất dữ liệu báo giá dưới định dạng JSON.
// Chỉ xuất các báo giá đã chọn; giữ nguyên cấu trúc để có thể nhập lại JSON.
function exportHistory() {
  const selectedRecords = records.filter((record) => selectedHistoryCodes.has(record.code));
  if (!selectedRecords.length) {
    $("history-transfer-status").textContent = "Hãy chọn ít nhất một báo giá để xuất JSON.";
    return;
  }
  const backup = {
    app: "Smart Quotation",
    version: 1,
    exportedAt: new Date().toISOString(),
    nextQuoteNumber,
    records: selectedRecords,
  };
  // Chuyển đối tượng thành JSON có thụt lề, rồi tạo tệp để trình duyệt tải xuống.
  const blob = new Blob([JSON.stringify(backup, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download =
    "smart-quotation-backup-" + new Date().toISOString().slice(0, 10) + ".json";
  document.body.append(link);
  link.click();
  link.remove();
  // Giải phóng URL tạm sau khi trình duyệt đã bắt đầu tải tệp.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  $("history-transfer-status").textContent =
    "Đã xuất " + selectedRecords.length + " báo giá ra tệp JSON.";
}

async function importHistory(file) {
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) {
      throw new Error("Tệp JSON vượt quá 20 MB.");
    }
    const backup = JSON.parse(await file.text());
    if (
      !backup ||
      backup.app !== "Smart Quotation" ||
      backup.version !== 1 ||
      !Array.isArray(backup.records) ||
      !backup.records.every(isValidBackupRecord)
    ) {
      throw new Error("Tệp không phải bản sao lưu Smart Quotation hợp lệ.");
    }

    const merged = [...records];
    const usedCodes = new Set(merged.map((record) => record.code));
    if (activeQuoteCode) usedCodes.add(activeQuoteCode);
    let nextNumber = Math.max(
      nextQuoteNumber,
      Number.isSafeInteger(backup.nextQuoteNumber) && backup.nextQuoteNumber > 0
        ? backup.nextQuoteNumber
        : 1,
    );
    for (const record of [...merged, ...backup.records]) {
      nextNumber = Math.max(nextNumber, quoteNumberFromCode(record.code) + 1);
    }
    if (activeQuoteCode) {
      nextNumber = Math.max(
        nextNumber,
        quoteNumberFromCode(activeQuoteCode) + 1,
      );
    }
    let added = 0;
    let duplicates = 0;
    let renamed = 0;
    for (const record of backup.records) {
      const imported = { ...record };
      if (!quoteStatuses.some(([value]) => value === imported.status)) {
        imported.status = "draft";
      }
      const sameContent = merged.some(
        (existing) =>
          JSON.stringify({ ...existing, code: "" }) ===
          JSON.stringify({ ...imported, code: "" }),
      );
      if (sameContent) {
        duplicates++;
        continue;
      }
      if (usedCodes.has(imported.code)) {
        do {
          imported.code =
            "QT-" +
            new Date().toISOString().slice(0, 10).replaceAll("-", "") +
            "-" +
            String(nextNumber++).padStart(3, "0");
        } while (
          usedCodes.has(imported.code) ||
          imported.code === activeQuoteCode
        );
        renamed++;
      }
      merged.push(imported);
      usedCodes.add(imported.code);
      added++;
    }
    merged.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    localStorage.setItem("smart-quotation-v2", JSON.stringify(merged));
    records = merged;
    nextQuoteNumber = nextNumber;
    try {
      localStorage.setItem("smart-quotation-next-code", String(nextNumber));
    } catch (error) {
      // The stored records still allow the next number to be recovered.
    }
    showHistory();
    $("history-transfer-status").textContent =
      "Đã nhập " +
      added +
      " báo giá; bỏ qua " +
      duplicates +
      " bản trùng" +
      (renamed ? "; đổi mã " + renamed + " bản bị trùng mã." : ".");
  } catch (error) {
    $("history-transfer-status").textContent =
      "Không thể nhập JSON: " + error.message;
  }
}

function issueQuoteCode() {
  const localDate = new Date();
  localDate.setMinutes(localDate.getMinutes() - localDate.getTimezoneOffset());
  const code =
    "QT-" +
    localDate.toISOString().slice(0, 10).replaceAll("-", "") +
    "-" +
    String(nextQuoteNumber++).padStart(3, "0");
  try {
    localStorage.setItem("smart-quotation-next-code", String(nextQuoteNumber));
  } catch (error) {
    // The quotation remains available in this session.
  }
  return code;
}

function updateHistorySelection() {
  const all = $("history-select-all");
  const selectedCount = records.filter((record) => selectedHistoryCodes.has(record.code)).length;
  all.disabled = records.length === 0;
  all.checked = records.length > 0 && selectedCount === records.length;
  all.indeterminate = selectedCount > 0 && selectedCount < records.length;
  $("export-history").disabled = records.length === 0;
  $("export-history").textContent = selectedCount
    ? "Xuất JSON (" + selectedCount + ")"
    : "Xuất JSON";
}

function showHistory() {
  const availableCodes = new Set(records.map((record) => record.code));
  for (const code of selectedHistoryCodes) {
    if (!availableCodes.has(code)) selectedHistoryCodes.delete(code);
  }
  $("history").replaceChildren();
  $("history-count").textContent = records.length + " báo giá";
  if (records.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 6;
    cell.className = "history-empty";
    cell.textContent = "Chưa có báo giá đã lưu.";
    row.append(cell);
    $("history").append(row);
    updateHistorySelection();
    return;
  }

  records.forEach((record, index) => {
    const row = document.createElement("tr");
    const selectCell = document.createElement("td");
    const checkbox = document.createElement("input");
    const codeCell = document.createElement("td");
    const customerCell = document.createElement("td");
    const priceCell = document.createElement("td");
    const statusCell = document.createElement("td");
    const actionsCell = document.createElement("td");
    const code = document.createElement("strong");
    const date = document.createElement("small");
    const status = document.createElement("select");
    const actions = document.createElement("div");
    const open = document.createElement("button");
    const remove = document.createElement("button");

    selectCell.className = "history-select-cell";
    checkbox.type = "checkbox";
    checkbox.checked = selectedHistoryCodes.has(record.code);
    checkbox.setAttribute("aria-label", "Chọn báo giá " + record.code + " để xuất JSON");
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedHistoryCodes.add(record.code);
      else selectedHistoryCodes.delete(record.code);
      updateHistorySelection();
    });
    selectCell.append(checkbox);
    codeCell.className = "history-code";
    code.textContent = record.code;
    date.textContent = new Date(record.date).toLocaleString("vi-VN");
    codeCell.append(code, date);
    customerCell.textContent =
      record.values.customer || "Khách hàng chưa đặt tên";
    priceCell.className = "history-price";
    priceCell.textContent = money(record.sale);

    status.className = "history-status";
    status.setAttribute("aria-label", "Trạng thái " + record.code);
    for (const [value, label] of quoteStatuses) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      status.append(option);
    }
    status.value = record.status;
    status.dataset.status = record.status;
    status.addEventListener("change", () => {
      record.status = status.value;
      status.dataset.status = status.value;
      if (!saveRecords()) {
        $("status").textContent =
          "Không thể lưu trạng thái vào bộ nhớ trình duyệt.";
      }
    });
    statusCell.append(status);

    open.type = "button";
    open.textContent = "Mở";
    open.setAttribute("aria-label", "Mở báo giá " + record.code);
    open.addEventListener("click", () => loadRecord(record));

    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "Xóa";
    remove.setAttribute("aria-label", "Xóa báo giá " + record.code);
    remove.addEventListener("click", () => {
      records.splice(index, 1);
      if (!saveRecords()) {
        $("status").textContent = "Không thể cập nhật bộ nhớ trình duyệt.";
      }
      showHistory();
    });

    actions.className = "history-actions";
    actions.append(open, remove);
    actionsCell.append(actions);
    row.append(selectCell, codeCell, customerCell, priceCell, statusCell, actionsCell);
    $("history").append(row);
  });
  updateHistorySelection();
}

function loadRecord(record) {
  activeQuoteCode = record.code || null;
  quoteCreatedAt = record.date || new Date().toISOString();
  for (const field of fields) {
    $(field).value = record.values[field] ?? "";
  }
  const savedContainers = containerLinesFromValues(record.values);
  if (savedContainers.length) {
    $("qty").value = savedContainers[0].qty;
    $("type").value = savedContainers[0].type;
  }
  $("extra-containers").replaceChildren();
  savedContainers.slice(1).forEach(addContainerRow);
  if (!$("commodity").value) $("commodity").value = "General Cargo";
  if (!record.values.shipmentType) $("shipmentType").value = "FCL";
  if (!record.values.mode) $("mode").value = "CY/CY";
  if (!record.values.validityType) $("validityType").value = "date";
  if (!record.values.vatMode) $("vatMode").value = "excluded";
  if (!record.values.quoteLanguage) $("quoteLanguage").value = "bilingual";
  $("showQuoteTotal").checked = record.showQuoteTotal !== false;
  $("fees").replaceChildren();
  record.items.forEach(addFeeRow);
  previousShipmentType = $("shipmentType").value;
  feeRowsByMode = { FCL: null, LCL: null };
  clearSalesContactError("salesPhone");
  clearSalesContactError("salesEmail");
  calculate();
}

for (const record of records) {
  const match = /^QT-(?:\d{8}-)?(\d+)$/.exec(record.code || "");
  if (match) {
    nextQuoteNumber = Math.max(nextQuoteNumber, Number(match[1]) + 1);
  }
}
let historyMigrated = false;
for (const record of [...records].reverse()) {
  if (!/^QT-(?:\d{8}-)?\d+$/.test(record.code || "")) {
    record.code = issueQuoteCode();
    historyMigrated = true;
  }
  if (!quoteStatuses.some(([value]) => value === record.status)) {
    record.status = "draft";
    historyMigrated = true;
  }
}
if (historyMigrated && !saveRecords()) {
  $("status").textContent =
    "Không thể cập nhật lịch sử vào bộ nhớ trình duyệt.";
}

// User actions
$("export-history").addEventListener("click", exportHistory);
$("history-select-all").addEventListener("change", (event) => {
  selectedHistoryCodes.clear();
  if (event.target.checked) {
    records.forEach((record) => selectedHistoryCodes.add(record.code));
  }
  $("history").querySelectorAll(".history-select-cell input").forEach((checkbox) => {
    checkbox.checked = event.target.checked;
  });
  updateHistorySelection();
});
$("import-history").addEventListener("click", () =>
  $("import-history-file").click(),
);
$("import-history-file").addEventListener("change", async (event) => {
  await importHistory(event.target.files[0]);
  event.target.value = "";
});

$("add").addEventListener("click", () => {
  addFeeRow();
  calculate();
});

$("new-quote").addEventListener("click", () => {
  loadRecord({
    values: {
      customer: "",
      carrier: "",
      pol: "",
      pod: "",
      commodity: "General Cargo",
      transitTime: "",
      term: "FOB",
      mode: "CY/CY",
      shipmentType: "FCL",
      validityType: "date",
      quoteValidUntil: "",
      qty: 1,
      type: "40HC",
      containers: [{ qty: 1, type: "40HC" }],
      teuFactor45: "",
      cbm: "",
      kg: "",
      packages: "",
      bl: 1,
      shipment: 1,
      notes: "",
      salesName: "",
      salesRole: "",
      salesPhone: "",
      salesEmail: "",
      vatMode: "excluded",
      quoteLanguage: "en",
      markup: 10,
    },
    items: [["", "", ""]],
  });
  activeQuoteCode = issueQuoteCode();
  calculate();
  $("status").textContent =
    "Đã tạo báo giá mới. Hãy nhập khoản phí và thông tin lô hàng.";
});

$("copy").addEventListener("click", async () => {
  if (!current || !validateRequiredForQuote()) return;
  const text = quoteText();

  try {
    await navigator.clipboard.writeText(text);
    $("status").textContent = "Đã sao chép báo giá khách hàng.";
  } catch (error) {
    const fallback = document.createElement("textarea");
    fallback.value = text;
    document.body.append(fallback);
    fallback.select();
    const copied = document.execCommand("copy");
    fallback.remove();
    $("status").textContent = copied
      ? "Đã sao chép báo giá."
      : "Không thể sao chép; hãy dùng chức năng In / Lưu PDF.";
  }
});

$("print").addEventListener("click", () => {
  if (!current || !validateRequiredForQuote()) return;
  if (!activeQuoteCode) activeQuoteCode = issueQuoteCode();
  renderPrintableQuote();
  window.print();
});

window.addEventListener("beforeprint", () => {
  if (current) {
    if (!activeQuoteCode) activeQuoteCode = issueQuoteCode();
    renderPrintableQuote();
  }
});

$("save").addEventListener("click", () => {
  if (!current || !validateRequiredForQuote()) return;
  const savedCode = activeQuoteCode || issueQuoteCode();
  const previous = records.find((record) => record.code === savedCode);
  records = records.filter((record) => record.code !== savedCode);
  records.unshift({
    ...current,
    code: savedCode,
    status: previous?.status || "draft",
    date: quoteCreatedAt,
  });
  activeQuoteCode = savedCode;
  $("status").textContent = saveRecords()
    ? "Đã lưu báo giá trên trình duyệt này."
    : "Không lưu được lâu dài; lịch sử chỉ tồn tại trong phiên này.";
  showHistory();
});

$("markup").addEventListener("input", () => {
  $("markup-number").value = $("markup").value;
});
$("markup-number").addEventListener("input", () => {
  const input = $("markup-number");
  const value = Number(input.value);
  if (Number.isFinite(value)) {
    const normalized = Math.min(100, Math.max(0, Math.round(value)));
    $("markup").value = normalized;
    if (input.value !== "" && value !== normalized) {
      input.value = normalized;
    }
  }
});
$("markup-number").addEventListener("change", () => {
  $("markup-number").value = $("markup").value;
});
$("shipmentType").addEventListener("change", changeShipmentType);
$("add-container").addEventListener("click", () => {
  const row = addContainerRow();
  row.querySelector(".container-qty").focus();
  calculate();
});
for (const id of ["salesPhone", "salesEmail"]) {
  $(id).addEventListener("input", () => clearSalesContactError(id));
  $(id).addEventListener("blur", () => validateSalesContact(id));
}
document.querySelector("main").addEventListener("input", calculate);
document.querySelector("main").addEventListener("change", calculate);
defaultFees.forEach(addFeeRow);
for (const id of [
  "customer",
  "carrier",
  "pol",
  "pod",
  "commodity",
  "salesName",
]) {
  $(id).required = true;
  $(id).closest("label").classList.add("required-field");
}
activeQuoteCode = issueQuoteCode();
calculate();
const compactScreen = window.matchMedia("(max-width: 550px)");
function syncCompactPanels() {
  const desktop = !compactScreen.matches;
  if (desktop) $("shipment-extra").open = true;
}
syncCompactPanels();
compactScreen.addEventListener("change", syncCompactPanels);
window.setInterval(updateQuoteDatePreview, 30_000);
window.addEventListener("focus", updateQuoteDatePreview);
showHistory();
