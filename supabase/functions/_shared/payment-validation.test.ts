import {
  assertPaystackPaymentMatches,
  isPaystackCheckoutUrl,
  PaystackPaymentMismatchError,
  resolvePaystackProviderReference,
} from "./payment-validation.ts";
import type { PaystackVerifiedTransaction } from "./payment-providers/paystack.ts";

function verified(overrides: Partial<PaystackVerifiedTransaction> = {}): PaystackVerifiedTransaction {
  return {
    id: 123456,
    reference: "RW1234567890abcdef",
    status: "success",
    amount: 5900000,
    currency: "NGN",
    paidAt: "2026-12-18T12:00:00.000Z",
    channel: "card",
    customerEmail: "sender@example.com",
    ...overrides,
  };
}

const expected = {
  reference: "RW1234567890abcdef",
  amountMinor: 5900000n,
  currency: "NGN",
  customerEmail: "sender@example.com",
};

Deno.test("Paystack payment guard accepts exact verified payment", () => {
  assertPaystackPaymentMatches(expected, verified());
});

Deno.test("Paystack payment guard compares customer email case-insensitively", () => {
  assertPaystackPaymentMatches(expected, verified({ customerEmail: "SENDER@example.com" }));
});

for (const [name, overrides] of [
  ["reference", { reference: "RWOTHER123456789" }],
  ["amount", { amount: 5899999 }],
  ["currency", { currency: "USD" }],
  ["customer", { customerEmail: "attacker@example.com" }],
  ["provider transaction ID", { id: Number.MAX_SAFE_INTEGER + 1 }],
] as const) {
  Deno.test(`Paystack payment guard rejects a mismatched ${name}`, () => {
    try {
      assertPaystackPaymentMatches(expected, verified(overrides));
      throw new Error("Expected payment mismatch.");
    } catch (error) {
      if (!(error instanceof PaystackPaymentMismatchError)) throw error;
    }
  });
}

Deno.test("Paystack checkout URL guard accepts only the official HTTPS checkout host", () => {
  if (!isPaystackCheckoutUrl("https://checkout.paystack.com/abc123")) {
    throw new Error("Expected valid Paystack checkout URL.");
  }
  for (const value of [
    "http://checkout.paystack.com/abc123",
    "https://checkout.paystack.com.attacker.example/abc123",
    "https://attacker.example/checkout.paystack.com",
    "javascript:alert(1)",
    "not-a-url",
  ]) {
    if (isPaystackCheckoutUrl(value)) throw new Error(`Unexpectedly accepted ${value}`);
  }
});

Deno.test("Paystack reference guard recovers an interrupted null reservation", () => {
  if (resolvePaystackProviderReference("RW1234567890abcdef", null) !== "RW1234567890abcdef") {
    throw new Error("Expected merchant reference to be safely recoverable.");
  }
});

Deno.test("Paystack reference guard preserves an existing matching provider reference", () => {
  if (resolvePaystackProviderReference("RW1234567890abcdef", "RW1234567890abcdef") !== "RW1234567890abcdef") {
    throw new Error("Expected matching provider reference to be preserved.");
  }
});

Deno.test("Paystack reference guard rejects replacement of a different provider reference", () => {
  try {
    resolvePaystackProviderReference("RW1234567890abcdef", "RWOTHER123456789");
    throw new Error("Expected conflicting provider reference to be rejected.");
  } catch (error) {
    if (!(error instanceof PaystackPaymentMismatchError)) throw error;
  }
});
