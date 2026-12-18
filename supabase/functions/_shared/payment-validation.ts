/**
 * Rewario — Paystack payment verification guards.
 *
 * Pure validation shared by authenticated verification and webhook flows.
 * This module never contacts a provider or mutates financial records.
 */
import type { PaystackVerifiedTransaction } from "./payment-providers/paystack.ts";

export interface ExpectedPaystackPayment {
  reference: string;
  amountMinor: bigint;
  currency: string;
  customerEmail: string;
}

export class PaystackPaymentMismatchError extends Error {
  readonly code = "PAYSTACK_PAYMENT_MISMATCH";

  constructor() {
    super("Paystack verification details do not match the original Rewario payment.");
    this.name = "PaystackPaymentMismatchError";
  }
}

export function assertPaystackPaymentMatches(
  expected: ExpectedPaystackPayment,
  verified: PaystackVerifiedTransaction,
): void {
  if (
    !expected.reference ||
    expected.amountMinor <= 0n ||
    expected.currency.trim().toUpperCase() !== "NGN" ||
    !expected.customerEmail
  ) {
    throw new PaystackPaymentMismatchError();
  }

  if (
    verified.reference !== expected.reference ||
    !Number.isSafeInteger(verified.amount) ||
    verified.amount <= 0 ||
    BigInt(verified.amount) !== expected.amountMinor ||
    verified.currency.trim().toUpperCase() !== expected.currency.trim().toUpperCase() ||
    !verified.customerEmail ||
    verified.customerEmail.trim().toLowerCase() !== expected.customerEmail.trim().toLowerCase() ||
    !Number.isSafeInteger(verified.id) ||
    verified.id <= 0
  ) {
    throw new PaystackPaymentMismatchError();
  }
}

/**
 * Recover the immutable provider reference after an interrupted reservation.
 * A pre-existing, different provider reference is never overwritten.
 */
export function resolvePaystackProviderReference(
  merchantReference: string,
  providerReference: string | null,
): string {
  if (
    !merchantReference ||
    (providerReference !== null && providerReference !== merchantReference)
  ) {
    throw new PaystackPaymentMismatchError();
  }
  return merchantReference;
}

/** Only the canonical HTTPS Paystack checkout host is accepted. */
export function isPaystackCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname === "checkout.paystack.com" &&
      url.username === "" &&
      url.password === "" &&
      url.port === "" &&
      url.pathname.length > 1;
  } catch {
    return false;
  }
}
