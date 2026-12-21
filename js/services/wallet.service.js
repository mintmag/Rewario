/**
 * Rewario Credit customer API boundary.
 * Credit balances and ledger rows are backend-controlled; browser roles do
 * not receive direct table access. These read/write routes remain disabled
 * until the dedicated customer Edge Functions and authorisation tests exist.
 */
function unavailable(code, message) {
  const error = new Error(message);
  error.code = code;
  error.status = "unavailable";
  return error;
}
export function getWalletServiceStatus() {
  return Object.freeze({
    status: "awaiting_customer_api",
    overviewEnabled: false,
    ledgerEnabled: false,
    topUpEnabled: false,
    directTableAccess: false
  });
}
export async function loadWalletOverview() {
  throw unavailable("WALLET_API_NOT_CONFIGURED", "Rewario Credit overview is awaiting its secure customer API. No balance has been loaded.");
}
export async function listWalletTransactions({ limit = 20, offset = 0 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10000) {
    throw new RangeError("Wallet history page parameters are invalid.");
  }
  throw unavailable("WALLET_LEDGER_API_NOT_CONFIGURED", "Rewario Credit history is not available yet.");
}
export async function createWalletTopUp(amountNaira) {
  if (!Number.isSafeInteger(amountNaira) || amountNaira < 100 || amountNaira > 5000000) {
    throw new TypeError("Enter a top-up amount between ₦100 and ₦5,000,000.");
  }
  throw unavailable("WALLET_TOPUP_NOT_CONFIGURED", "Rewario Credit top-up is awaiting payment partner approval. No payment has been requested.");
}
