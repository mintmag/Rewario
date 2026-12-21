import { requestAirtimeTopup, requestDataBundle } from "/js/providers/vtu.adapter.js";

const form = document.querySelector("#value-service-form");
const status = document.querySelector("#value-form-status");
const tabs = [...document.querySelectorAll("[data-mode]")];
const airtimeFields = document.querySelector("#airtime-fields");
const dataFields = document.querySelector("#data-fields");
const amount = document.querySelector("#value-amount");
const bundle = document.querySelector("#value-bundle");
let mode = "airtime";

function setMode(next) {
  mode = next === "data" ? "data" : "airtime";
  airtimeFields.hidden = mode !== "airtime";
  dataFields.hidden = mode !== "data";
  amount.required = mode === "airtime";
  bundle.required = mode === "data";
  tabs.forEach(tab => {
    const active = tab.dataset.mode === mode;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  status.textContent = "";
}
tabs.forEach(tab => tab.addEventListener("click", () => setMode(tab.dataset.mode)));

form?.addEventListener("submit", async event => {
  event.preventDefault();
  status.textContent = "";
  const network = document.querySelector("#value-network").value;
  const phone = document.querySelector("#value-phone").value;
  try {
    if (mode === "airtime") await requestAirtimeTopup({ network, phone, amount: Number(amount.value) });
    else await requestDataBundle({ network, phone, bundleCode: bundle.value });
    status.textContent = "Request prepared.";
  } catch (error) {
    status.textContent = "Airtime and data purchases are not available just yet. Please try again later.";
  }
});
setMode("airtime");
