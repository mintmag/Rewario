/**
 * Rewario — payment provider verification guards.
 *
 * Pure validation shared by authenticated verification and webhook flows.
 * This module never contacts a provider or mutates financial records.
 */
import type { PaystackVerifiedTransaction } from "./payment-providers/paystack.ts";
import type { FlutterwaveVerifiedTransaction } from "./payment-providers/flutterwave.ts";


export { PaymentVerificationMismatchError as PaystackPaymentMismatchError };

export interface ExpectedGiftPaymentVerification {
  reference: string;
  amountMinor: bigint;
  currency: string;
  customerEmail: string;
}

export type ExpectedPaystackPayment = ExpectedGiftPaymentVerification;

export class PaymentVerificationMismatchError extends Error {
  readonly code = "PAYMENT_VERIFICATION_MISMATCH";

  constructor() {
    super("Provider verification details do not match the original Rewario payment.");
    this.name = "PaymentVerificationMismatchError";
  }
}

export function assertPaystackPaymentMatches(
  expected: ExpectedGiftPaymentVerification,
  verified: PaystackVerifiedTransaction,
): void {
  if (
    !expected.reference ||
    expected.amountMinor <= 0n ||
    expected.currency.trim().toUpperCase() !== "NGN" ||
    !expected.customerEmail
  ) {
    throw new PaymentVerificationMismatchError();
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
    throw new PaymentVerificationMismatchError();
  }
}

/** Exact-match guard for Flutterwave Standard collection verification. */
export function assertFlutterwavePaymentMatches(
  expected: ExpectedGiftPaymentVerification,
  verified: FlutterwaveVerifiedTransaction,
): void {
  if (
    !expected.reference ||
    expected.amountMinor <= 0n ||
    expected.currency.trim().toUpperCase() !== "NGN" ||
    !expected.customerEmail ||
    verified.reference !== expected.reference ||
    verified.amountMinor !== expected.amountMinor ||
    verified.currency.trim().toUpperCase() !== expected.currency.trim().toUpperCase() ||
    !verified.customerEmail ||
    verified.customerEmail.trim().toLowerCase() !== expected.customerEmail.trim().toLowerCase() ||
    !Number.isSafeInteger(verified.id) ||
    verified.id <= 0
  ) {
    throw new PaymentVerificationMismatchError();
  }
}

export interface FlutterwaveWebhookEvent {
  event: string;
  reference: string;
  providerTransactionId: string;
  webhookEventId: string;
}

/** Parse Flutterwave v3 and current v4 charge event identity without trusting payment facts. */
export function parseFlutterwaveWebhookEvent(payload: unknown): FlutterwaveWebhookEvent {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new PaymentVerificationMismatchError();
  }
  const root = payload as Record<string, unknown>;
  const dataValue = root.data;
  if (typeof dataValue !== "object" || dataValue === null || Array.isArray(dataValue)) {
    throw new PaymentVerificationMismatchError();
  }
  const data = dataValue as Record<string, unknown>;
  const event = typeof root.type === "string" ? root.type : root.event;
  const referenceValue = typeof data.tx_ref === "string" ? data.tx_ref : data.reference;
  const transactionId = typeof data.id === "string" || typeof data.id === "number"
    ? String(data.id)
    : "";
  const eventId = typeof root.id === "string" ? root.id : "";
  if (
    typeof event !== "string" ||
    !/^[a-z][a-z0-9_.-]{2,99}$/i.test(event) ||
    typeof referenceValue !== "string" ||
    !/^[A-Za-z0-9_-]{8,100}$/.test(referenceValue) ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(transactionId) ||
    (eventId !== "" && !/^[A-Za-z0-9_-]{1,128}$/.test(eventId))
  ) {
    throw new PaymentVerificationMismatchError();
  }
  return {
    event,
    reference: referenceValue,
    providerTransactionId: transactionId,
    webhookEventId: eventId || `${event}:${referenceValue}:${transactionId}`,
  };
}

export interface PaystackWebhookEvent {
  event: string;
  reference: string;
  providerTransactionId: number;
}

/** Parse only the event identity required for safe reconciliation. */
export function parsePaystackWebhookEvent(payload: unknown): PaystackWebhookEvent {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new PaymentVerificationMismatchError();
  }
  const root = payload as Record<string, unknown>;
  if (
    typeof root.event !== "string" ||
    root.event.trim().length === 0 ||
    root.event.length > 100 ||
    typeof root.data !== "object" ||
    root.data === null ||
    Array.isArray(root.data)
  ) {
    throw new PaymentVerificationMismatchError();
  }
  const data = root.data as Record<string, unknown>;
  const reference = typeof data.reference === "string" ? data.reference.trim() : "";
  const providerTransactionId = typeof data.id === "number" || typeof data.id === "string"
    ? Number(data.id)
    : Number.NaN;
  if (
    !reference ||
    reference.length > 100 ||
    !Number.isSafeInteger(providerTransactionId) ||
    providerTransactionId <= 0
  ) {
    throw new PaymentVerificationMismatchError();
  }
  return { event: root.event, reference, providerTransactionId };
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
    throw new PaymentVerificationMismatchError();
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
