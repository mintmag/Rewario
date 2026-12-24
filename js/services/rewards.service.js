import { invokeAuthenticatedFunction } from "./edge-functions.js";

const PAGE_LIMIT = 20;
const MAX_OFFSET = 10000;

export function getRewardsServiceStatus() {
  return Object.freeze({
    status: "read_only",
    overviewEnabled: true,
    historyEnabled: true,
    redemptionEnabled: false,
    automaticPointDecay: false
  });
}

export async function loadRewardsOverview() {
  const result = await invokeAuthenticatedFunction("customer-rewards-overview", {});
  const account = result?.account;
  if (!account || !["active", "restricted", "suspended", "closed", "not_started"].includes(account.account_status) ||
      !["points_balance", "lifetime_points_earned", "lifetime_points_redeemed"].every((key) =>
        typeof account[key] === "string" && /^(0|[1-9][0-9]*)$/.test(account[key]))) {
    throw new Error("The Rewario Rewards response is invalid.");
  }
  if (result.automatic_point_decay !== false || result.redemption_enabled !== false) {
    throw new Error("The Rewario Rewards policy response is invalid.");
  }
  return { account, automaticPointDecay: false, redemptionEnabled: false };
}

export async function listRewardsActivity({ limit = PAGE_LIMIT, offset = 0 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    throw new RangeError("Rewards history page parameters are invalid.");
  }
  const result = await invokeAuthenticatedFunction("customer-rewards-activity", { limit, offset });
  if (!Array.isArray(result?.activity) || !result?.pagination ||
      result.pagination.limit !== limit || result.pagination.offset !== offset ||
      typeof result.pagination.has_more !== "boolean") {
    throw new Error("The Rewario Rewards activity response is invalid.");
  }
  for (const entry of result.activity) {
    if (!entry || typeof entry.id !== "string" ||
        !["credit", "debit"].includes(entry.direction) ||
        typeof entry.points !== "string" || !/^[1-9][0-9]*$/.test(entry.points) ||
        typeof entry.balance_after !== "string" || !/^(0|[1-9][0-9]*)$/.test(entry.balance_after)) {
      throw new Error("The Rewario Rewards activity contains an invalid entry.");
    }
  }
  return result;
}

export async function redeemRewardPoints(points) {
  if (!Number.isSafeInteger(points) || points <= 0) {
    throw new TypeError("Enter a positive whole-number points amount.");
  }
  const error = new Error("Using your Rewario Rewards points is not available yet.");
  error.code = "REWARDS_REDEMPTION_NOT_CONFIGURED";
  error.status = "unavailable";
  throw error;
}
