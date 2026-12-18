import {
  assertFlutterwavePaymentMatches,
  assertPaystackPaymentMatches,
  isPaystackCheckoutUrl,
  parsePaystackWebhookEvent,
  PaystackPaymentMismatchError,
  resolvePaystackProviderReference,
} from "./payment-validation.ts";
import type { PaystackVerifiedTransaction } from "./payment-providers/paystack.ts";
import type { FlutterwaveVerifiedTransaction } from "./payment-providers/flutterwave.ts";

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

Deno.test("Paystack webhook parser extracts a valid event identity", () => {
  const result = parsePaystackWebhookEvent({
    event: "charge.success",
    data: { id: 123456, reference: "RW1234567890abcdef" },
  });
  if (
    result.event !== "charge.success" ||
    result.reference !== "RW1234567890abcdef" ||
    result.providerTransactionId !== 123456
  ) {
    throw new Error("Webhook event identity was not parsed correctly.");
  }
});

Deno.test("Paystack webhook parser accepts a numeric-string transaction ID", () => {
  const result = parsePaystackWebhookEvent({
    event: "charge.success",
    data: { id: "123456", reference: "RW1234567890abcdef" },
  });
  if (result.providerTransactionId !== 123456) {
    throw new Error("Numeric-string provider ID was not normalized.");
  }
});

for (const [name, payload] of [
  ["non-object payload", null],
  ["missing event", { data: { id: 123, reference: "RW12345678" } }],
  ["missing data", { event: "charge.success" }],
  ["missing reference", { event: "charge.success", data: { id: 123 } }],
  ["unsafe provider ID", { event: "charge.success", data: { id: Number.MAX_SAFE_INTEGER + 1, reference: "RW12345678" } }],
  ["non-numeric provider ID", { event: "charge.success", data: { id: "not-a-number", reference: "RW12345678" } }],
] as const) {
  Deno.test(`Paystack webhook parser rejects ${name}`, () => {
    try {
      parsePaystackWebhookEvent(payload);
      throw new Error("Expected malformed webhook payload to be rejected.");
    } catch (error) {
      if (!(error instanceof PaystackPaymentMismatchError)) throw error;
    }
  });
}

function flutterwaveVerified(
  overrides: Partial<FlutterwaveVerifiedTransaction> = {},
): FlutterwaveVerifiedTransaction {
  return {
    id: 987654,
    reference: "RW1234567890abcdef",
    status: "successful",
    amountMinor: 5900000n,
    currency: "NGN",
    customerEmail: "sender@example.com",
    ...overrides,
  };
}

Deno.test("Flutterwave payment guard accepts an exact verified payment", () => {
  assertFlutterwavePaymentMatches(expected, flutterwaveVerified());
});

Deno.test("Flutterwave payment guard rejects amount, reference, currency and customer mismatches", () => {
  for (const overrides of [
    { amountMinor: 5899999n },
    { reference: "RWOTHER123456789" },
    { currency: "USD" },
    { customerEmail: "attacker@example.com" },
    { id: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    try {
      assertFlutterwavePaymentMatches(expected, flutterwaveVerified(overrides));
      throw new Error("Expected Flutterwave payment mismatch.");
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "PaymentVerificationMismatchError") throw error;
    }
  }
});
