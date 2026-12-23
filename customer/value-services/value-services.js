const form = document.querySelector("#value-service-form");
const status = document.querySelector("#value-form-status");
const network = document.querySelector("#value-network");
const phone = document.querySelector("#value-phone");
const amount = document.querySelector("#value-amount");
const airtimeFields = document.querySelector("#airtime-fields");
const dataFields = document.querySelector("#data-fields");
const bundle = document.querySelector("#value-bundle");
const submit = document.querySelector("#value-preview-submit");
const preview = document.querySelector("#value-request-preview");
const tabs = [...document.querySelectorAll("[data-mode]")];
let mode = "airtime";

function announce(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}
function setMode(nextMode) {
  if (!["airtime", "data"].includes(nextMode)) return;
  mode = nextMode;
  for (const tab of tabs) {
    const active = tab.dataset.mode === mode;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  }
  airtimeFields.hidden = mode !== "airtime";
  dataFields.hidden = mode !== "data";
  amount.disabled = mode !== "airtime";
  bundle.disabled = true;
  submit.disabled = mode !== "airtime";
  submit.textContent = mode === "airtime" ? "Preview airtime request" : "Data catalogue unavailable";
  preview.hidden = true;
  announce(mode === "airtime"
    ? "Airtime preview is available. Purchases remain disabled."
    : "Data bundles will appear after an approved provider catalogue is connected. No bundle or price has been invented.");
}
for (const tab of tabs) tab.addEventListener("click", () => setMode(tab.dataset.mode));

function formatNaira(value) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(value);
}
function showPreview(rows) {
  preview.replaceChildren();
  const heading = document.createElement("h3");
  heading.textContent = "Airtime request preview";
  const list = document.createElement("dl");
  for (const [label, value] of rows) {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value;
    list.append(term, detail);
  }
  const note = document.createElement("p");
  note.className = "bill-preview-note";
  note.textContent = "Preview only. No provider was contacted, no payment was collected and no airtime was delivered.";
  preview.append(heading, list, note);
  preview.hidden = false;
}
form?.addEventListener("submit", event => {
  event.preventDefault();
  preview.hidden = true;
  if (mode !== "airtime") {
    announce("The data bundle catalogue is not configured yet. No purchase can be submitted.", "error");
    return;
  }
  const number = phone.value.trim().replace(/[\s().-]/g, "");
  const normalized = number.startsWith("+234") ? "0" + number.slice(4) : number;
  const naira = Number(amount.value);
  if (!["mtn", "airtel", "glo", "9mobile"].includes(network.value)) {
    announce("Choose a supported mobile network.", "error");
    network.focus();
    return;
  }
  if (!/^0(?:70|80|81|90|91)\d{8}$/.test(normalized)) {
    announce("Enter a valid 11-digit Nigerian mobile number.", "error");
    phone.focus();
    return;
  }
  if (!Number.isSafeInteger(naira) || naira < 50 || naira > 500000) {
    announce("Enter an airtime amount between ₦50 and ₦500,000.", "error");
    amount.focus();
    return;
  }
  showPreview([
    ["Service", "Airtime"],
    ["Network", network.options[network.selectedIndex].text],
    ["Recipient", normalized],
    ["Requested amount", formatNaira(naira)],
    ["Service fee", "To be confirmed"],
    ["Total", "To be confirmed before payment"]
  ]);
  announce("Your airtime request preview is ready. This is not a purchase.");
});
setMode("airtime");
