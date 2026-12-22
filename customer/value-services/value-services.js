const form = document.querySelector("#value-service-form");
const status = document.querySelector("#value-form-status");

// Airtime and data are not open for purchase yet. Keep every control
// unavailable until approved services and live transaction checks are ready.
form?.querySelectorAll("input, select, button").forEach((control) => {
  control.disabled = true;
});
document.querySelectorAll("[data-mode]").forEach((tab) => {
  tab.disabled = true;
  tab.setAttribute("aria-disabled", "true");
});
if (status) {
  status.textContent = "Airtime and data purchases are not available just yet.";
}
