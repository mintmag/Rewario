import { validateBillPreviewRequest } from "../../js/services/bill-preview.service.js";

const form = document.querySelector("#bill-preview-form");
const category = document.querySelector("#bill-category");
const provider = document.querySelector("#bill-provider");
const meterTypeField = document.querySelector("#meter-type-field");
const packageField = document.querySelector("#package-field");
const referenceLabel = document.querySelector("#account-reference-label");
const referenceInput = document.querySelector("#account-reference");
const referenceHelp = document.querySelector("#account-reference-help");
const amountInput = document.querySelector("#bill-amount");
const preview = document.querySelector("#bill-preview");
const status = document.querySelector("#bill-preview-status");

const CATEGORY_COPY = Object.freeze({
  electricity: { label: "Meter number", placeholder: "Enter meter number", help: "Enter the meter number shown on your electricity bill." },
  television: { label: "Decoder / IUC number", placeholder: "Enter decoder or IUC number", help: "Enter the decoder or smart-card reference required by your TV provider." },
  internet: { label: "Internet account number", placeholder: "Enter internet account number", help: "Enter the subscriber or account reference shown by your internet provider." }
});

function setCategory() {
  const value = category.value;
  const copy = CATEGORY_COPY[value] || CATEGORY_COPY.electricity;
  referenceLabel.textContent = copy.label;
  referenceInput.placeholder = copy.placeholder;
  referenceHelp.textContent = copy.help;
  meterTypeField.hidden = value !== "electricity";
  packageField.hidden = value === "electricity";
  preview.hidden = true;
  status.textContent = "";
}
function formatNaira(value) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(value);
}
category.addEventListener("change", setCategory);
form.addEventListener("submit", (event) => {
  event.preventDefault();
  preview.hidden = true;
  let request;
  try {
    request = validateBillPreviewRequest({
      category: category.value,
      providerCode: provider.value || null,
      accountReference: referenceInput.value,
      meterType: document.querySelector("#meter-type").value,
      packageCode: document.querySelector("#bill-package").value || null,
      amountNaira: Number(amountInput.value)
    });
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Check the bill request details.";
    status.dataset.kind = "error";
    if (error?.message?.includes("amount")) amountInput.focus();
    else referenceInput.focus();
    return;
  }

  const copy = CATEGORY_COPY[request.category];
  const rows = [
    ["Bill category", category.options[category.selectedIndex].text],
    ["Provider", request.providerCode || "Awaiting approved provider catalogue"],
    [copy.label, request.accountReference],
    ...(request.category === "electricity" ? [["Meter type", request.meterType]] : [["Package", request.packageCode || "Awaiting provider catalogue"]]),
    ["Requested amount", formatNaira(request.amountNaira)]
  ];
  preview.replaceChildren();
  const heading = document.createElement("h3");
  heading.textContent = "Request preview";
  const list = document.createElement("dl");
  for (const [label, value] of rows) {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value;
    list.append(term, detail);
  }
  const notice = document.createElement("p");
  notice.className = "bill-preview-note";
  notice.textContent = "Preview only. No provider has been contacted, no account has been validated, no payment has been collected and no bill has been paid.";
  preview.append(heading, list, notice);
  preview.hidden = false;
  status.textContent = "Your request preview is ready. Bill payments will open after provider approval and end-to-end testing.";
  status.dataset.kind = "info";
});
setCategory();
