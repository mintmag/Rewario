import { isRecord, ValidationError, type JsonObject } from "./validation.ts";

export const REWARDS_HISTORY_DEFAULT_LIMIT = 20;
export const REWARDS_HISTORY_MAX_LIMIT = 50;
export const REWARDS_HISTORY_MAX_OFFSET = 10000;

const ENTRY_TYPES = new Set([
  "purchase_earning", "gift_earning", "referral_reward", "campaign_bonus",
  "activity_reward", "redemption", "manual_adjustment", "reversal",
]);

export function parseRewardsHistoryPage(input: unknown): { limit: number; offset: number } {
  if (!isRecord(input)) throw new ValidationError("Rewards history parameters are invalid.");
  for (const key of Object.keys(input)) {
    if (key !== "limit" && key !== "offset") {
      throw new ValidationError("Rewards history contains unsupported parameters.");
    }
  }
  const limit = input.limit === undefined ? REWARDS_HISTORY_DEFAULT_LIMIT : input.limit;
  const offset = input.offset === undefined ? 0 : input.offset;
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > REWARDS_HISTORY_MAX_LIMIT) {
    throw new ValidationError("limit must be an integer between 1 and 50.");
  }
  if (!Number.isInteger(offset) || (offset as number) < 0 || (offset as number) > REWARDS_HISTORY_MAX_OFFSET) {
    throw new ValidationError("offset must be an integer between 0 and 10000.");
  }
  return { limit: limit as number, offset: offset as number };
}

function pointsString(value: unknown, field: string, allowZero: boolean): string {
  let result: string;
  if (typeof value === "string") result = value;
  else if (typeof value === "number" && Number.isSafeInteger(value)) result = String(value);
  else if (typeof value === "bigint") result = value.toString();
  else throw new Error(`Rewards data contains an invalid ${field}.`);
  if (!/^(0|[1-9][0-9]*)$/.test(result) || (!allowZero && result === "0")) {
    throw new Error(`Rewards data contains an invalid ${field}.`);
  }
  return result;
}

function requiredText(row: JsonObject, field: string, max = 80): string {
  const value = row[field];
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new Error(`Rewards data contains an invalid ${field}.`);
  }
  return value.trim();
}

export function serializeRewardsAccount(input: unknown) {
  if (!isRecord(input)) throw new Error("Rewards account data is invalid.");
  const status = requiredText(input, "account_status");
  if (!["active", "restricted", "suspended", "closed"].includes(status)) {
    throw new Error("Rewards account status is invalid.");
  }
  return {
    account_status: status,
    points_balance: pointsString(input.points_balance, "points balance", true),
    lifetime_points_earned: pointsString(input.lifetime_points_earned, "lifetime points earned", true),
    lifetime_points_redeemed: pointsString(input.lifetime_points_redeemed, "lifetime points redeemed", true),
  };
}

export function serializeRewardsLedgerEntry(input: unknown) {
  if (!isRecord(input)) throw new Error("Rewards activity data is invalid.");
  const id = requiredText(input, "id", 36);
  const entryType = requiredText(input, "entry_type");
  const direction = requiredText(input, "direction");
  const createdAt = requiredText(input, "created_at", 40);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      !ENTRY_TYPES.has(entryType) || !["credit", "debit"].includes(direction) ||
      !Number.isFinite(Date.parse(createdAt))) {
    throw new Error("Rewards activity data is invalid.");
  }
  return {
    id,
    entry_type: entryType,
    direction,
    points: pointsString(input.points, "points amount", false),
    balance_after: pointsString(input.balance_after, "resulting points balance", true),
    created_at: createdAt,
  };
}
