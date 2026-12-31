import { getProviderStatus } from "./provider-registry.js";

const CATEGORIES = new Set(["electricity", "television", "internet"]);
const METER_TYPES = new Set(["prepaid", "postpaid"]);

export function validateBillPaymentRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("A bill-payment request is required.");
  }
  const category = String(input.category || "").toLowerCase();
  if (!CATEGORIES.has(category)) throw new TypeError("Choose electricity, television or internet.");
  const accountReference = String(input.accountReference || "").trim();
  if (accountReference.length < 4 || accountReference.length > 40 ||
      !/^[A-Za-z0-9-]+$/.test(accountReference)) {
    throw new TypeError("Enter a valid provider account or meter reference.");
  }
  const amount = Number(input.amount);
  if (!Number.isSafeInteger(amount) || amount < 100 || amount > 5000000) {
    throw new TypeError("Bill amount must be between ₦100 and ₦5,000,000.");
  }
  const request = { category, accountReference, amountMinor: amount * 100, currency: "NGN" };
  if (category === "electricity") {
    const meterType = String(input.meterType || "").toLowerCase();
    if (!METER_TYPES.has(meterType)) throw new TypeError("Choose prepaid or postpaid meter type.");
    request.meterType = meterType;
  } else {
    const packageCode = String(input.packageCode || "").trim();
    if (!/^[A-Za-z0-9_-]{2,60}$/.test(packageCode)) {
      throw new TypeError("Choose a valid provider package.");
    }
    request.packageCode = packageCode;
  }
  return Object.freeze(request);
}

/** Server-side fulfilment only. Never call a biller from browser code. */
export async function requestBillPayment(input) {
  validateBillPaymentRequest(input);
  const provider = getProviderStatus("bills");
  const error = new Error(provider.enabled
    ? "Bill-payment fulfilment is server-only and has not been activated."
    : "Bill payments are awaiting provider approval. No bill request has been sent.");
  error.code = "BILL_PROVIDER_NOT_CONFIGURED";
  error.status = "unavailable";
  throw error;
}
