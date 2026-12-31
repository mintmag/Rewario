import { ValidationError } from "./validation.ts";

export const SENT_GIFTS_PAGE_DEFAULT = 10;
export const SENT_GIFTS_PAGE_MAX = 25;
export const SENT_GIFTS_OFFSET_MAX = 5000;

export const SENT_GIFT_STATUSES = [
  "draft", "payment_pending", "paid", "activated", "delivered",
  "scheduled", "opened", "partially_redeemed", "redeemed",
  "expired", "refunded", "cancelled",
] as const;

export type SentGiftStatus = typeof SENT_GIFT_STATUSES[number];

export function parseSentGiftPageParameters(params: URLSearchParams): {
  limit: number;
  offset: number;
  status: SentGiftStatus | null;
} {
  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (!["limit", "offset", "status"].includes(key)) {
      throw new ValidationError("The sent-gifts query contains unsupported parameters.");
    }
    if (seen.has(key)) {
      throw new ValidationError("The sent-gifts query contains duplicate parameters.");
    }
    seen.add(key);
  }
  const rawLimit = params.get("limit");
  const rawOffset = params.get("offset");
  const rawStatus = params.get("status");
  const limit = rawLimit === null ? SENT_GIFTS_PAGE_DEFAULT : Number(rawLimit);
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  if (!Number.isInteger(limit) || limit < 1 || limit > SENT_GIFTS_PAGE_MAX) {
    throw new ValidationError("limit must be an integer between 1 and 25.");
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > SENT_GIFTS_OFFSET_MAX) {
    throw new ValidationError("offset must be an integer between 0 and 5000.");
  }
  if (rawStatus !== null && !SENT_GIFT_STATUSES.includes(rawStatus as SentGiftStatus)) {
    throw new ValidationError("The requested gift status is not supported.");
  }
  return { limit, offset, status: rawStatus as SentGiftStatus | null };
}
