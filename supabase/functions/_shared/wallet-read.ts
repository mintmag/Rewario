import { isRecord, ValidationError, type JsonObject } from "./validation.ts";

export const WALLET_HISTORY_DEFAULT_LIMIT = 20;
export const WALLET_HISTORY_MAX_LIMIT = 50;
export const WALLET_HISTORY_MAX_OFFSET = 10000;

const ENTRY_TYPES = new Set([
  "top_up", "gift_credit", "purchase", "refund",
  "manual_adjustment", "transfer_in", "transfer_out",
]);

export interface WalletHistoryPage {
  limit: number;
  offset: number;
}

export function parseWalletHistoryPage(input: unknown): WalletHistoryPage {
  if (!isRecord(input)) {
    throw new ValidationError("Wallet history parameters are invalid.");
  }
  for (const key of Object.keys(input)) {
    if (key !== "limit" && key !== "offset") {
      throw new ValidationError("Wallet history contains unsupported parameters.");
    }
  }
  const limit = input.limit === undefined ? WALLET_HISTORY_DEFAULT_LIMIT : input.limit;
  const offset = input.offset === undefined ? 0 : input.offset;
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > WALLET_HISTORY_MAX_LIMIT) {
    throw new ValidationError("limit must be an integer between 1 and 50.");
  }
  if (!Number.isInteger(offset) || (offset as number) < 0 || (offset as number) > WALLET_HISTORY_MAX_OFFSET) {
    throw new ValidationError("offset must be an integer between 0 and 10000.");
  }
  return { limit: limit as number, offset: offset as number };
}

function minorUnitString(value: unknown, field: string, allowZero: boolean): string {
  let result: string;
  if (typeof value === "string") result = value;
  else if (typeof value === "number" && Number.isSafeInteger(value)) result = String(value);
  else if (typeof value === "bigint") result = value.toString();
  else throw new Error(`Wallet data contains an invalid ${field}.`);
  if (!/^(0|[1-9][0-9]*)$/.test(result) || (!allowZero && result === "0")) {
    throw new Error(`Wallet data contains an invalid ${field}.`);
  }
  return result;
}

function requiredText(row: JsonObject, field: string, max = 80): string {
  const value = row[field];
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new Error(`Wallet data contains an invalid ${field}.`);
  }
  return value.trim();
}

export function serializeWalletAccount(input: unknown) {
  if (!isRecord(input)) throw new Error("Wallet account data is invalid.");
  const accountType = requiredText(input, "account_type");
  const status = requiredText(input, "status");
  const currency = requiredText(input, "currency_code", 3);
  if (accountType !== "general" || !["active", "suspended", "closed"].includes(status) || currency !== "NGN") {
    throw new Error("Wallet account data does not match the supported Rewario Credit account.");
  }
  return {
    account_type: accountType,
    status,
    currency_code: currency,
    available_balance_minor: minorUnitString(input.available_balance_minor, "available balance", true),
  };
}

export function serializeWalletLedgerEntry(input: unknown) {
  if (!isRecord(input)) throw new Error("Wallet transaction data is invalid.");
  const id = requiredText(input, "id", 36);
  const entryType = requiredText(input, "entry_type");
  const direction = requiredText(input, "direction");
  const currency = requiredText(input, "currency_code", 3);
  const createdAt = requiredText(input, "created_at", 40);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      !ENTRY_TYPES.has(entryType) || !["credit", "debit"].includes(direction) ||
      currency !== "NGN" || !Number.isFinite(Date.parse(createdAt))) {
    throw new Error("Wallet transaction data is invalid.");
  }
  return {
    id,
    entry_type: entryType,
    direction,
    amount_minor: minorUnitString(input.amount_minor, "transaction amount", false),
    balance_after_minor: minorUnitString(input.balance_after_minor, "resulting balance", true),
    currency_code: currency,
    created_at: createdAt,
  };
}
