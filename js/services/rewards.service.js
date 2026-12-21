/**
 * Rewario Rewards customer API boundary.
 * Points are not money, Rewario Credit or gift redemption value. The
 * authoritative points balance and history must come from server APIs.
 */
function unavailable(code, message) {
  const error = new Error(message);
  error.code = code;
  error.status = "unavailable";
  return error;
}
export function getRewardsServiceStatus() {
  return Object.freeze({
    status: "awaiting_customer_api",
    overviewEnabled: false,
    historyEnabled: false,
    redemptionEnabled: false,
    automaticPointDecay: false
  });
}
export async function loadRewardsOverview() {
  throw unavailable("REWARDS_API_NOT_CONFIGURED", "Your Rewario Rewards balance is awaiting its secure customer API. No points balance has been loaded.");
}
export async function listRewardsActivity({ limit = 20, offset = 0 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10000) {
    throw new RangeError("Rewards history page parameters are invalid.");
  }
  throw unavailable("REWARDS_HISTORY_API_NOT_CONFIGURED", "Rewario Rewards activity is not available yet.");
}
export async function redeemRewardPoints(points) {
  if (!Number.isSafeInteger(points) || points <= 0) {
    throw new TypeError("Enter a positive whole-number points amount.");
  }
  throw unavailable("REWARDS_REDEMPTION_NOT_CONFIGURED", "Rewards redemption is awaiting its approved catalogue and secure transaction API.");
}
