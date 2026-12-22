import { getProviderStatus, listProviderStatuses } from "./provider-registry.js";

function assert(value, message) { if (!value) throw new Error(message); }
function assertThrows(fn, message) {
  try { fn(); } catch (error) { assert(String(error.message).includes(message), "Unexpected error: " + error.message); return; }
  throw new Error("Expected operation to throw.");
}

Deno.test("provider registry lists each external integration once", () => {
  const statuses = listProviderStatuses();
  const categories = statuses.map((item) => item.category);
  assert(new Set(categories).size === categories.length, "Provider categories must be unique.");
  for (const required of ["payments", "vtu", "bills", "sms", "whatsapp", "email", "ai", "logistics", "travel", "mobility", "voice_call"]) {
    assert(categories.includes(required), "Missing provider category: " + required);
  }
});

Deno.test("external integrations remain disabled pending provider approval", () => {
  for (const provider of listProviderStatuses()) {
    assert(provider.enabled === false, provider.category + " must remain disabled before approval.");
    assert(provider.status === "awaiting_approval", provider.category + " must report awaiting approval.");
    assert(Array.isArray(provider.requiredConfiguration) && provider.requiredConfiguration.length > 0, provider.category + " must list configuration requirements.");
  }
});

Deno.test("payment route declares Paystack primary and Flutterwave backup", () => {
  const payment = getProviderStatus("payments");
  assert(payment.primary === "paystack", "Paystack should be the primary payment route.");
  assert(payment.backup === "flutterwave", "Flutterwave should be the separately selected backup route.");
});

Deno.test("provider registry never exposes credentials or endpoint values", () => {
  const serialized = JSON.stringify(listProviderStatuses());
  assert(!serialized.includes("secret_key"), "Secret values must not be exposed.");
  assert(!serialized.includes("https://"), "Provider endpoints must not be exposed.");
});

Deno.test("unknown provider categories are rejected", () => {
  assertThrows(() => getProviderStatus("unknown"), "Unknown Rewario provider");
});
