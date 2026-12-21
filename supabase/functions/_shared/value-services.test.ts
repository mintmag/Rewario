import {
  canTransitionValueTransaction,
  isTerminalValueTransactionState,
  normalizeNigerianMobileNumber,
  resolveProviderOutcome,
  transitionValueTransaction,
  validateValueServiceRequest,
  "ValueServiceTransitionError",
  "ValueServiceValidationError",
} from "./value-services.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function assertThrows(operation: () => unknown, typeName: string, message: string): void {
  let error: unknown;
  try { operation(); } catch (caught) { error = caught; }
  assert(error instanceof Error && error.name === typeName, message);
}

Deno.test("normalizes Nigerian mobile numbers without guessing a network", () => {
  assert(normalizeNigerianMobileNumber("0803 123 4567") === "+2348031234567", "Local number was not normalized.");
  assert(normalizeNigerianMobileNumber("+234-803-123-4567") === "+2348031234567", "International number was not normalized.");
  assertThrows(() => normalizeNigerianMobileNumber("0803123"), "ValueServiceValidationError", "Short number must be rejected.");
  assertThrows(() => normalizeNigerianMobileNumber("08031234567 ext 4"), "ValueServiceValidationError", "Extensions must be rejected.");
});

Deno.test("validates standalone airtime and data requests independently of gift redemption", () => {
  const airtime = validateValueServiceRequest({
    serviceType: "airtime", recipient: "08031234567", amountMinor: 50000, currency: "NGN",
  });
  assert(airtime.recipient === "+2348031234567", "Airtime recipient was not normalized.");
  const data = validateValueServiceRequest({
    serviceType: "data", recipient: "+2348031234567", amountMinor: 100000,
    currency: "NGN", productCode: "network-plan-001",
  });
  assert(data.productCode === "network-plan-001", "Data product code was not preserved.");
  assertThrows(() => validateValueServiceRequest({
    serviceType: "data", recipient: "08031234567", amountMinor: 1000, currency: "NGN",
  }), "ValueServiceValidationError", "Data without a selected bundle must be rejected.");
});

Deno.test("validates category, NGN currency, amount limits and strict allow-list", () => {
  assertThrows(() => validateValueServiceRequest({
    serviceType: "gift_redemption", recipient: "08031234567", amountMinor: 1000, currency: "NGN",
  }), "ValueServiceValidationError", "Gift redemption must not be treated as a standalone service.");
  assertThrows(() => validateValueServiceRequest({
    serviceType: "airtime", recipient: "08031234567", amountMinor: 1000, currency: "USD",
  }), "ValueServiceValidationError", "Non-NGN currency must be rejected.");
  assertThrows(() => validateValueServiceRequest({
    serviceType: "airtime", recipient: "08031234567", amountMinor: 50, currency: "NGN",
  }, { minimumMinor: 100 }), "ValueServiceValidationError", "Below-minimum amount must be rejected.");
  assertThrows(() => validateValueServiceRequest({
    serviceType: "airtime", recipient: "08031234567", amountMinor: 1001, currency: "NGN", admin: true,
  }), "ValueServiceValidationError", "Unknown fields must be rejected.");
});

Deno.test("enforces explicit transaction transitions and terminal states", () => {
  assert(canTransitionValueTransaction("paid", "submitting"), "Paid transaction should be submittable.");
  assert(canTransitionValueTransaction("unknown", "succeeded"), "Reconciliation must be able to resolve unknown to success.");
  assert(!canTransitionValueTransaction("succeeded", "submitting"), "Succeeded transaction must not be resubmitted.");
  assert(!canTransitionValueTransaction("cancelled", "processing"), "Cancelled transaction must remain terminal.");
  assert(transitionValueTransaction("processing", "unknown") === "unknown", "Unknown outcome was not preserved.");
  assert(isTerminalValueTransactionState("succeeded"), "Success should be terminal.");
  assert(!isTerminalValueTransactionState("unknown"), "Unknown is not terminal; it requires reconciliation.");
  assertThrows(() => transitionValueTransaction("succeeded", "submitting"), "ValueServiceTransitionError", "Illegal transition must throw.");
});

Deno.test("ambiguous provider outcomes never trigger blind duplicate submissions", () => {
  const uncertain = resolveProviderOutcome({ kind: "uncertain" });
  assert(uncertain.state === "unknown", "Uncertain provider result must become unknown.");
  assert(uncertain.retrySubmission === false, "Unknown outcome must not trigger a second submission.");
  assert(uncertain.requiresReconciliation, "Unknown outcome must be reconciled.");
  const accepted = resolveProviderOutcome({ kind: "accepted", providerReference: "provider-ref-1" });
  assert(accepted.state === "processing", "Accepted provider result must be tracked as processing.");
  assert(accepted.retrySubmission === false, "Accepted result must never be blindly retried.");
  const success = resolveProviderOutcome({ kind: "succeeded", providerReference: "provider-ref-2" });
  assert(success.state === "succeeded", "Verified provider success must be preserved.");
});
