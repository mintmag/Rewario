import { listVtuDataBundles, normaliseNigerianMobileNumber, validateAirtimePreviewRequest, purchaseVtu } from "/js/services/vtu.service.js";

const form = document.querySelector("#value-service-form");
const status = document.querySelector("#value-form-status");
const network = document.querySelector("#value-network");
const phone = document.querySelector("#value-phone");
const amount = document.querySelector("#value-amount");
const airtimeFields = document.querySelector("#airtime-fields");
const dataFields = document.querySelector("#data-fields");
const bundle = document.querySelector("#value-bundle");
const bundleStatus = document.querySelector("#value-bundle-status");
const submit = document.querySelector("#value-preview-submit");
const preview = document.querySelector("#value-request-preview");
const tabs = [...document.querySelectorAll("[data-mode]")];
let mode = "airtime";
let catalogueNetwork = "";
let catalogueBundles = [];
let catalogueRequest = 0;

function announce(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}
function formatNaira(value) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 2 }).format(value);
}
function renderBundleOptions() {
  const selected = bundle.value;
  bundle.replaceChildren(new Option("Choose a data bundle", ""));
  for (const item of catalogueBundles) {
    const option = new Option(item.name + " — " + formatNaira(item.amountMinor / 100), item.code);
    bundle.add(option);
  }
  if (catalogueBundles.some(item => item.code === selected)) bundle.value = selected;
  bundle.disabled = catalogueBundles.length === 0;
  submit.disabled = mode === "data" && !bundle.value;
}
async function loadDataBundles() {
  const selectedNetwork = network.value;
  const request = ++catalogueRequest;
  catalogueNetwork = "";
  catalogueBundles = [];
  renderBundleOptions();
  if (!selectedNetwork) {
    bundleStatus.textContent = "Choose a network to load its current data bundles.";
    return;
  }
  bundleStatus.textContent = "Loading available bundles…";
  try {
    const result = await listVtuDataBundles(selectedNetwork);
    if (request !== catalogueRequest || mode !== "data" || network.value !== selectedNetwork) return;
    catalogueNetwork = result.network;
    catalogueBundles = result.bundles;
    renderBundleOptions();
    bundleStatus.textContent = catalogueBundles.length
      ? "Showing " + catalogueBundles.length + " bundles returned by the provider."
      : "No bundles are currently available for this network.";
    if (!catalogueBundles.length) announce("No data bundles are currently available for this network.");
  } catch (error) {
    if (request !== catalogueRequest) return;
    bundleStatus.textContent = error.message || "The data bundle catalogue is unavailable.";
    announce(bundleStatus.textContent + " No bundle or price has been invented.", "error");
  }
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
  preview.hidden = true;
  if (mode === "airtime") {
    catalogueRequest++;
    submit.disabled = false;
    submit.textContent = "Review airtime purchase";
    announce("Review your airtime details, then confirm payment with Rewario Credit.");
  } else {
    submit.textContent = "Review data purchase";
    announce("Loading the current provider catalogue.");
    void loadDataBundles();
  }
}
for (const tab of tabs) tab.addEventListener("click", () => setMode(tab.dataset.mode));
network.addEventListener("change", () => {
  preview.hidden = true;
  if (mode === "data") void loadDataBundles();
});
bundle.addEventListener("change", () => {
  submit.disabled = mode === "data" && !bundle.value;
});

function showPreview(title, rows, noteText, onConfirm) {
  preview.replaceChildren();
  const heading = document.createElement("h3");
  heading.textContent = title;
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
  note.textContent = noteText;
  preview.append(heading, list, note);
  if (typeof onConfirm === "function") {
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "button button-primary value-submit";
    confirm.textContent = "Pay with Rewario Credit";
    confirm.addEventListener("click", async () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      confirm.textContent = "Processing securely…";
      try {
        await onConfirm();
        confirm.textContent = "Purchase submitted";
      } catch (error) {
        confirm.disabled = false;
        confirm.textContent = "Retry status safely";
        announce(error.message || "The purchase could not be completed. Check transaction history before trying again.", "error");
      }
    });
    preview.append(confirm);
  }
  preview.hidden = false;
}
form?.addEventListener("submit", event => {
  event.preventDefault();
  preview.hidden = true;
  let normalized;
  if (!["mtn", "airtel", "glo", "9mobile"].includes(network.value)) {
    announce("Choose a supported mobile network.", "error");
    network.focus();
    return;
  }
  try {
    normalized = normaliseNigerianMobileNumber(phone.value);
  } catch (error) {
    announce(error.message || "Enter a valid Nigerian mobile number.", "error");
    phone.focus();
    return;
  }
  const networkName = network.options[network.selectedIndex].text;
  if (mode === "data") {
    const selected = catalogueBundles.find(item => item.code === bundle.value);
    if (!selected || catalogueNetwork !== network.value) {
      announce("Load and choose a current data bundle before preparing the preview.", "error");
      return;
    }
    const purchaseNetwork = network.value;
    const purchasePhone = normalized;
    const idempotencyKey = crypto.randomUUID();
    showPreview("Review your data purchase", [
      ["Service", "Data bundle"],
      ["Network", networkName],
      ["Recipient", normalized],
      ["Bundle", selected.name],
      ["Provider catalogue amount", formatNaira(selected.amountMinor / 100)],
      ["Service fee", "To be confirmed"],
      ["Final total", "To be confirmed before payment"]
    ], "Your Rewario Credit balance will be charged only after you confirm below.", async () => {
      const result = await purchaseVtu({
        serviceType: "data", network: purchaseNetwork, phone: purchasePhone,
        amountMinor: selected.amountMinor, productCode: selected.code, idempotencyKey
      });
      announce(result.message, result.status === "succeeded" ? "success" : result.status === "refunded" ? "error" : "info");
    });
    announce("Review the recipient and bundle, then confirm when ready.");
    return;
  }
  const naira = Number(amount.value);
  try {
    validateAirtimePreviewRequest({ network: network.value, phone: phone.value, amountNaira: naira });
  } catch (error) {
    announce(error.message || "Enter a valid airtime amount.", "error");
    amount.focus();
    return;
  }
  const purchaseNetwork = network.value;
  const purchasePhone = normalized;
  const idempotencyKey = crypto.randomUUID();
  showPreview("Review your airtime purchase", [
    ["Service", "Airtime"],
    ["Network", networkName],
    ["Recipient", normalized],
    ["Requested amount", formatNaira(naira)],
    ["Service fee", "To be confirmed"],
    ["Total", "To be confirmed before payment"]
  ], "Your Rewario Credit balance will be charged only after you confirm below.", async () => {
    const result = await purchaseVtu({
      serviceType: "airtime", network: purchaseNetwork, phone: purchasePhone,
      amountMinor: Math.round(naira * 100), idempotencyKey
    });
    announce(result.message, result.status === "succeeded" ? "success" : result.status === "refunded" ? "error" : "info");
  }); 
  announce("Review the recipient and amount, then confirm when ready.");
});
setMode("airtime");
