const CATEGORIES = new Set(["electricity", "television", "internet"]);
const METER_TYPES = new Set(["prepaid", "postpaid"]);

/** Validates a bill request for display only. It never contacts a biller or collects payment. */
export function validateBillPreviewRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Bill request details are required.");
  }
  const category = String(input.category ?? "").trim().toLowerCase();
  if (!CATEGORIES.has(category)) throw new TypeError("Choose a supported bill category.");

  const accountReference = String(input.accountReference ?? "").trim();
  if (accountReference.length < 4 || accountReference.length > 40 ||
      /[\u0000-\u001f\u007f]/.test(accountReference)) {
    throw new TypeError("Enter a valid customer or meter reference.");
  }

  const amountNaira = input.amountNaira;
  if (!Number.isSafeInteger(amountNaira) || amountNaira < 100 || amountNaira > 5000000) {
    throw new RangeError("Enter an amount between ₦100 and ₦5,000,000.");
  }

  let meterType = null;
  if (category === "electricity") {
    meterType = String(input.meterType ?? "").trim().toLowerCase();
    if (!METER_TYPES.has(meterType)) throw new TypeError("Choose prepaid or postpaid meter type.");
  }

  const providerCode = input.providerCode == null ? null : String(input.providerCode).trim();
  if (providerCode && !/^[a-z0-9_-]{2,60}$/i.test(providerCode)) {
    throw new TypeError("Choose a valid bill provider.");
  }
  const packageCode = input.packageCode == null ? null : String(input.packageCode).trim();
  if (packageCode && !/^[a-z0-9_-]{2,60}$/i.test(packageCode)) {
    throw new TypeError("Choose a valid subscription package.");
  }

  return Object.freeze({
    category,
    providerCode: providerCode || null,
    accountReference,
    meterType,
    packageCode: packageCode || null,
    amountNaira,
    currency: "NGN",
    mode: "preview_only"
  });
}
