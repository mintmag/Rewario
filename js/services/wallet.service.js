import { invokeAuthenticatedFunction } from "./edge-functions.js";

const PAGE_LIMIT = 20;
const MAX_OFFSET = 10000;

export function getWalletServiceStatus() {
  return Object.freeze({
    status: "read_only",
    overviewEnabled: true,
    ledgerEnabled: true,
    topUpEnabled: false,
    directTableAccess: false
  });
}

export async function loadWalletOverview() {
  const result = await invokeAuthenticatedFunction("customer-wallet-overview", {});
  const account = result?.account;
  if (!account || account.account_type !== "general" || account.currency_code !== "NGN" ||
      !["active", "suspended", "closed"].includes(account.status) ||
      typeof account.available_balance_minor !== "string" ||
      !/^(0|[1-9][0-9]*)$/.test(account.available_balance_minor)) {
    throw new Error("The Rewario Credit account response is invalid.");
  }
  return { account, topUpEnabled: result.top_up_enabled === true };
}

export async function listWalletTransactions({ limit = PAGE_LIMIT, offset = 0 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    throw new RangeError("Wallet history page parameters are invalid.");
  }
  const result = await invokeAuthenticatedFunction("customer-wallet-transactions", { limit, offset });
  if (!Array.isArray(result?.transactions) || !result?.pagination ||
      result.pagination.limit !== limit || result.pagination.offset !== offset ||
      typeof result.pagination.has_more !== "boolean") {
    throw new Error("The Rewario Credit activity response is invalid.");
  }
  for (const entry of result.transactions) {
    if (!entry || typeof entry.id !== "string" ||
        !["credit", "debit"].includes(entry.direction) ||
        typeof entry.amount_minor !== "string" || !/^[1-9][0-9]*$/.test(entry.amount_minor) ||
        typeof entry.balance_after_minor !== "string" || !/^(0|[1-9][0-9]*)$/.test(entry.balance_after_minor)) {
      throw new Error("The Rewario Credit activity contains an invalid transaction.");
    }
  }
  return result;
}

export async function createWalletTopUp(amountNaira) {
  if (!Number.isSafeInteger(amountNaira) || amountNaira < 100 || amountNaira > 5000000) {
    throw new TypeError("Enter a top-up amount between ₦100 and ₦5,000,000.");
  }
  const error = new Error("Adding money to Rewario Credit is not available yet.");
  error.code = "WALLET_TOPUP_NOT_CONFIGURED";
  error.status = "unavailable";
  throw error;
}
