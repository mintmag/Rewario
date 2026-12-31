import { ValidationError } from "./validation.ts";

export type AdminGiftRedemptionAction =
  | { action: "list"; status: "pending" | "processing" | "fulfilled" | "failed" | "cancelled" | "all"; limit: number; offset: number }
  | { action: "fulfill"; orderId: string; providerReference: string }
  | { action: "fail" | "cancel"; orderId: string; reason: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES = ["pending","processing","fulfilled","failed","cancelled","all"] as const;

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("A valid administrative redemption request is required.");
  }
  return value as Record<string, unknown>;
}

function assertOnlyKeys(record: Record<string, unknown>, keys: string[]) {
  const allowed = new Set(keys);
  if (Object.keys(record).some((key) => !allowed.has(key))) {
    throw new ValidationError("The administrative request contains unsupported fields.");
  }
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined || value === null || value === "") return fallback;
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new ValidationError(label + " is outside the permitted range.");
  }
  return number;
}

export function parseAdminGiftRedemptionAction(value: unknown): AdminGiftRedemptionAction {
  const body = asRecord(value);
  const action = typeof body.action === "string" ? body.action : "";

  if (action === "list") {
    assertOnlyKeys(body, ["action","status","limit","offset"]);
    const status = body.status === undefined ? "pending" : body.status;
    if (typeof status !== "string" || !STATUSES.includes(status as typeof STATUSES[number])) {
      throw new ValidationError("Choose a valid redemption order status.");
    }
    return {
      action,
      status: status as typeof STATUSES[number],
      limit: boundedInteger(body.limit, 30, 1, 100, "Page size"),
      offset: boundedInteger(body.offset, 0, 0, 10000, "Page offset"),
    };
  }

  if (action === "fulfill") {
    assertOnlyKeys(body, ["action","order_id","provider_reference"]);
    const orderId = typeof body.order_id === "string" ? body.order_id.trim() : "";
    const providerReference = typeof body.provider_reference === "string" ? body.provider_reference.trim() : "";
    if (!UUID_PATTERN.test(orderId)) throw new ValidationError("A valid redemption order ID is required.");
    if (!/^[A-Za-z0-9._:-]{3,200}$/.test(providerReference)) {
      throw new ValidationError("A verified provider or merchant reference is required.");
    }
    return { action, orderId, providerReference };
  }

  if (action === "fail" || action === "cancel") {
    assertOnlyKeys(body, ["action","order_id","reason"]);
    const orderId = typeof body.order_id === "string" ? body.order_id.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!UUID_PATTERN.test(orderId)) throw new ValidationError("A valid redemption order ID is required.");
    if (reason.length < 3 || reason.length > 500) {
      throw new ValidationError("Provide a reason between 3 and 500 characters.");
    }
    return { action, orderId, reason };
  }

  throw new ValidationError("Choose a supported administrative redemption action.");
}
