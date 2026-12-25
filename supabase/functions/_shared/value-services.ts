/**
 * Rewario standalone value-services domain contract.
 *
 * This module is deliberately provider-neutral. It defines safe transaction
 * state handling before any VTU provider is selected or activated. It does not
 * submit transactions, charge customers, or claim that a service is live.
 */
export const VALUE_SERVICE_TYPES = Object.freeze([
  "airtime", "data", "electricity", "television", "internet",
] as const);

export type ValueServiceType = typeof VALUE_SERVICE_TYPES[number];

export const VALUE_TRANSACTION_STATES = Object.freeze([
  "created", "payment_pending", "paid", "submitting", "processing",
  "succeeded", "failed", "unknown", "reversed", "refunded", "cancelled",
] as const);

export type ValueTransactionState = typeof VALUE_TRANSACTION_STATES[number];

export type ProviderOutcome =
  | { kind: "accepted"; providerReference: string }
  | { kind: "processing"; providerReference?: string }
  | { kind: "succeeded"; providerReference: string }
  | { kind: "failed"; providerReference?: string; reasonCode?: string }
  | { kind: "uncertain"; providerReference?: string };

export interface ValueServiceRequest {
  serviceType: ValueServiceType;
  recipient: string;
  amountMinor: number;
  currency: "NGN";
  productCode?: string;
}

export interface ProviderSubmission {
  internalTransactionId: string;
  idempotencyKey: string;
  serviceType: ValueServiceType;
  recipient: string;
  amountMinor: number;
  currency: "NGN";
  productCode?: string;
}

export interface ValueProviderAdapter {
  readonly providerKey: string;
  submit(input: ProviderSubmission): Promise<ProviderOutcome>;
  lookup(providerReference: string): Promise<ProviderOutcome>;
}

const TERMINAL = new Set<ValueTransactionState>([
  "succeeded", "failed", "reversed", "refunded", "cancelled",
]);

const TRANSITIONS: Readonly<Record<ValueTransactionState, readonly ValueTransactionState[]>> = Object.freeze({
  created: ["payment_pending", "cancelled"],
  payment_pending: ["paid", "failed", "cancelled", "refunded"],
  paid: ["submitting", "refunded"],
  submitting: ["processing", "succeeded", "failed", "unknown"],
  processing: ["succeeded", "failed", "unknown", "reversed", "refunded"],
  succeeded: ["reversed", "refunded"],
  failed: ["refunded"],
  unknown: ["processing", "succeeded", "failed", "reversed", "refunded"],
  reversed: ["refunded"],
  refunded: [],
  cancelled: [],
});

export class ValueServiceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValueServiceValidationError";
  }
}

export class ValueServiceTransitionError extends Error {
  constructor(from: ValueTransactionState, to: ValueTransactionState) {
    super("Value transaction cannot move from " + from + " to " + to + ".");
    this.name = "ValueServiceTransitionError";
  }
}

export function normalizeNigerianMobileNumber(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValueServiceValidationError("Enter a valid Nigerian mobile number.");
  }
  const compact = value.trim().replace(/[\s().-]/g, "");
  let digits = compact.replace(/^\+/, "");
  if (!/^\d+$/.test(digits)) {
    throw new ValueServiceValidationError("Enter a valid Nigerian mobile number.");
  }
  if (digits.startsWith("234")) digits = "0" + digits.slice(3);
  if (!/^0[789][01]\d{8}$/.test(digits)) {
    throw new ValueServiceValidationError("Enter a valid 11-digit Nigerian mobile number.");
  }
  return "+234" + digits.slice(1);
}

export function validateValueServiceRequest(
  value: unknown,
  limits: { minimumMinor?: number; maximumMinor?: number } = {},
): ValueServiceRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValueServiceValidationError("A valid value-service request is required.");
  }
  const body = value as Record<string, unknown>;
  const allowed = new Set(["serviceType", "recipient", "amountMinor", "currency", "productCode"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValueServiceValidationError("The request contains unsupported fields.");
  }
  if (typeof body.serviceType !== "string" ||
      !(VALUE_SERVICE_TYPES as readonly string[]).includes(body.serviceType)) {
    throw new ValueServiceValidationError("Choose a supported value-service category.");
  }
  if (body.currency !== "NGN") {
    throw new ValueServiceValidationError("Only NGN transactions are currently supported.");
  }
  const minimum = limits.minimumMinor ?? 1;
  const maximum = limits.maximumMinor ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum) ||
      minimum < 1 || maximum < minimum ||
      !Number.isSafeInteger(body.amountMinor) ||
      (body.amountMinor as number) < minimum ||
      (body.amountMinor as number) > maximum) {
    throw new ValueServiceValidationError("Enter an amount within the permitted transaction limits.");
  }
  const recipient = typeof body.recipient === "string"
    ? body.recipient.trim()
    : "";
  if (!recipient || recipient.length > 160 || /[\u0000-\u001f\u007f]/.test(recipient)) {
    throw new ValueServiceValidationError("Enter a valid service recipient.");
  }
  const isMobile = body.serviceType === "airtime" || body.serviceType === "data";
  const normalizedRecipient = isMobile
    ? normalizeNigerianMobileNumber(recipient)
    : recipient;
  const hasProductCode = body.productCode !== undefined && body.productCode !== null && body.productCode !== "";
  if (isMobile && body.serviceType === "data" && !hasProductCode) {
    throw new ValueServiceValidationError("Choose a data bundle before continuing.");
  }
  if (hasProductCode && (typeof body.productCode !== "string" ||
      body.productCode.trim().length < 1 || body.productCode.trim().length > 100 ||
      /[\u0000-\u001f\u007f]/.test(body.productCode))) {
    throw new ValueServiceValidationError("The selected service product is invalid.");
  }
  return Object.freeze({
    serviceType: body.serviceType as ValueServiceType,
    recipient: normalizedRecipient,
    amountMinor: body.amountMinor as number,
    currency: "NGN",
    ...(hasProductCode ? { productCode: (body.productCode as string).trim() } : {}),
  });
}

export function canTransitionValueTransaction(
  from: ValueTransactionState,
  to: ValueTransactionState,
): boolean {
  return (TRANSITIONS[from] ?? []).includes(to);
}

export function transitionValueTransaction(
  from: ValueTransactionState,
  to: ValueTransactionState,
): ValueTransactionState {
  if (!canTransitionValueTransaction(from, to)) {
    throw new ValueServiceTransitionError(from, to);
  }
  return to;
}

/**
 * An ambiguous provider response is not a failure and must never trigger a
 * blind second submission. Reconcile by provider reference or the same
 * idempotency key before any further fulfilment attempt.
 */
export function resolveProviderOutcome(
  outcome: ProviderOutcome,
): { state: ValueTransactionState; retrySubmission: false; requiresReconciliation: boolean } {
  switch (outcome.kind) {
    case "accepted":
      if (!outcome.providerReference.trim()) {
        return { state: "unknown", retrySubmission: false, requiresReconciliation: true };
      }
      return { state: "processing", retrySubmission: false, requiresReconciliation: false };
    case "processing":
      return { state: "processing", retrySubmission: false, requiresReconciliation: true };
    case "succeeded":
      if (!outcome.providerReference.trim()) {
        return { state: "unknown", retrySubmission: false, requiresReconciliation: true };
      }
      return { state: "succeeded", retrySubmission: false, requiresReconciliation: false };
    case "failed":
      return { state: "failed", retrySubmission: false, requiresReconciliation: false };
    case "uncertain":
      return { state: "unknown", retrySubmission: false, requiresReconciliation: true };
  }
}

export function isTerminalValueTransactionState(state: ValueTransactionState): boolean {
  return TERMINAL.has(state);
}
