import { getSupabaseClient } from "../supabase.js";

const NETWORKS = new Set(["mtn", "airtel", "glo", "9mobile"]);
const NIGERIAN_MOBILE = /^0(?:70|80|81|90|91)\d{8}$/;

function safeError(error) {
  let message = "The value service is temporarily unavailable.";
  if (typeof error?.message === "string" && error.message.length < 240) message = error.message;
  if (error?.context instanceof Response) {
    return error.context.clone().json().then(payload =>
      typeof payload?.message === "string" && payload.message.length < 240
        ? payload.message
        : message
    ).catch(() => message);
  }
  return Promise.resolve(message);
}

/** Normalises and validates a Nigerian mobile number without contacting a provider. */
export function normaliseNigerianMobileNumber(value) {
  if (typeof value !== "string") throw new TypeError("Enter a valid Nigerian mobile number.");
  let number = value.trim().replace(/[\s().-]/g, "");
  if (number.startsWith("+234")) number = "0" + number.slice(4);
  else if (number.startsWith("234")) number = "0" + number.slice(3);
  if (!NIGERIAN_MOBILE.test(number)) {
    throw new TypeError("Enter a valid 11-digit Nigerian mobile number.");
  }
  return number;
}

/** Builds a display-safe airtime preview. This function never initiates a purchase. */
export function validateAirtimePreviewRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Airtime request details are required.");
  }
  const network = String(input.network ?? "").trim().toLowerCase();
  if (!NETWORKS.has(network)) throw new TypeError("Choose a supported mobile network.");
  const recipient = normaliseNigerianMobileNumber(input.phone);
  const amountNaira = input.amountNaira;
  if (!Number.isSafeInteger(amountNaira) || amountNaira < 50 || amountNaira > 500000) {
    throw new RangeError("Enter an airtime amount between ₦50 and ₦500,000.");
  }
  return Object.freeze({ network, recipient, amountNaira, currency: "NGN", mode: "preview_only" });
}

export async function listVtuDataBundles(network) {
  const selected = String(network ?? "").trim().toLowerCase();
  if (!NETWORKS.has(selected)) throw new TypeError("Choose a supported mobile network.");
  const { data, error } = await getSupabaseClient().functions.invoke(
    "vtu-data-bundles?network=" + encodeURIComponent(selected),
    { method: "GET" }
  );
  if (error) {
    const message = await safeError(error);
    const failure = new Error(message);
    failure.code = "VTU_CATALOGUE_UNAVAILABLE";
    throw failure;
  }
  if (!data || data.success !== true || data.data?.network !== selected || !Array.isArray(data.data?.bundles)) {
    throw new Error("The data bundle catalogue returned an invalid response.");
  }
  const bundles = data.data.bundles.map(item => {
    const code = String(item?.code ?? "");
    const name = String(item?.name ?? "");
    const amountMinor = Number(item?.amount_minor);
    if (!/^[A-Za-z0-9_-]{2,60}$/.test(code) || !name || name.length > 120 ||
        !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || item?.currency !== "NGN") {
      throw new Error("The provider returned an invalid data bundle.");
    }
    return Object.freeze({ code, name, amountMinor, currency: "NGN" });
  });
  return Object.freeze({ network: selected, bundles: Object.freeze(bundles) });
}


/** Purchases airtime or data using the customer's Rewario Credit balance. */
export async function purchaseVtu(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Purchase details are required.");
  }
  const serviceType = String(input.serviceType || "").toLowerCase();
  if (!["airtime", "data"].includes(serviceType)) throw new TypeError("Choose airtime or data.");
  const network = String(input.network || "").toLowerCase();
  if (!NETWORKS.has(network)) throw new TypeError("Choose a supported mobile network.");
  const recipient = normaliseNigerianMobileNumber(input.phone);
  const amountMinor = input.amountMinor;
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 5000 || amountMinor > 50000000) {
    throw new RangeError("The purchase amount is outside the permitted range.");
  }
  const productCode = serviceType === "data" ? String(input.productCode || "").trim() : undefined;
  if (serviceType === "data" && !/^[A-Za-z0-9_-]{2,60}$/.test(productCode)) {
    throw new TypeError("Choose a current data bundle.");
  }
  const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
  if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{16,200}$/.test(idempotencyKey)) {
    throw new TypeError("A valid purchase reference is required.");
  }
  const body = {
    service_type: serviceType,
    network,
    recipient,
    amount_minor: amountMinor,
    ...(productCode ? { product_code: productCode } : {})
  };
  const { data, error } = await getSupabaseClient().functions.invoke("vtu-purchase", {
    body,
    headers: { "Idempotency-Key": idempotencyKey }
  });
  if (error) {
    const message = await safeError(error);
    const failure = new Error(message);
    failure.code = "VTU_PURCHASE_UNAVAILABLE";
    failure.idempotencyKey = idempotencyKey;
    throw failure;
  }
  if (!data || data.success !== true || !data.data ||
      typeof data.data.transaction_id !== "string" ||
      !["succeeded", "processing", "unknown", "refunded"].includes(data.data.status)) {
    throw new Error("The purchase status could not be confirmed. Check your transaction history before trying again.");
  }
  return Object.freeze({
    transactionId: data.data.transaction_id,
    status: data.data.status,
    amountMinor: Number(data.data.amount_minor),
    currency: data.data.currency,
    message: typeof data.message === "string" ? data.message : "Your purchase status has been updated.",
    idempotencyKey
  });
}
