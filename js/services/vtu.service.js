import { getSupabaseClient } from "../supabase.js";

const NETWORKS = new Set(["mtn", "airtel", "glo", "9mobile"]);
const NIGERIAN_MOBILE = /^0(?:70|80|81|90|91)\d{8}$/;

function safeError(error) {
  let message = "The data bundle catalogue is temporarily unavailable.";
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


/** Obtain a short-lived authorisation for the exact airtime/data purchase. */
export async function authorizeVtuPurchase(input) {
  const serviceType = input?.serviceType;
  if (!["airtime", "data"].includes(serviceType)) throw new TypeError("Choose airtime or data.");
  const network = String(input.network || "").toLowerCase();
  if (!NETWORKS.has(network)) throw new TypeError("Choose a supported mobile network.");
  const recipient = normaliseNigerianMobileNumber(input.recipient);
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 5000 || input.amountMinor > 50000000) {
    throw new RangeError("The purchase amount is outside the permitted range.");
  }
  if (serviceType === "data" && (typeof input.productCode !== "string" || !/^[A-Za-z0-9_-]{2,60}$/.test(input.productCode))) {
    throw new TypeError("Choose a valid data bundle.");
  }
  if (typeof input.pin !== "string" || !/^\d{6}$/.test(input.pin)) throw new TypeError("Enter your six-digit transaction PIN.");
  const body = {
    intent_type: "vtu_purchase", service_type: serviceType, network, recipient,
    amount_minor: input.amountMinor, pin: input.pin,
    ...(serviceType === "data" ? { product_code: input.productCode } : {})
  };
  const { data, error } = await getSupabaseClient().functions.invoke("authorize-transaction", { body });
  if (error) {
    const message = await safeError(error);
    const failure = new Error(message);
    failure.code = error?.context?.status === 409 ? "TRANSACTION_PIN_SETUP_REQUIRED"
      : error?.context?.status === 423 ? "TRANSACTION_PIN_LOCKED"
      : error?.context?.status === 401 ? "TRANSACTION_PIN_INCORRECT"
      : "TRANSACTION_AUTHORISATION_FAILED";
    throw failure;
  }
  if (data?.success !== true || typeof data.data?.authorization_token !== "string" ||
      !/^[a-f0-9]{64}$/.test(data.data.authorization_token)) {
    throw new Error("Your purchase could not be authorised. Please try again.");
  }
  return data.data.authorization_token;
}

/** Consume the approval with the atomic wallet reservation and provider request. */
export async function purchaseVtu(input) {
  if (typeof input?.idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{16,200}$/.test(input.idempotencyKey)) {
    throw new TypeError("A secure purchase reference is required.");
  }
  if (typeof input.authorizationToken !== "string" || !/^[a-f0-9]{64}$/.test(input.authorizationToken)) {
    throw new TypeError("Confirm this purchase with your transaction PIN.");
  }
  const body = {
    service_type: input.serviceType, network: input.network,
    recipient: normaliseNigerianMobileNumber(input.recipient),
    amount_minor: input.amountMinor, authorization_token: input.authorizationToken,
    ...(input.serviceType === "data" ? { product_code: input.productCode } : {})
  };
  const { data, error } = await getSupabaseClient().functions.invoke("vtu-purchase", {
    body, headers: { "Idempotency-Key": input.idempotencyKey }
  });
  if (error) {
    const message = await safeError(error);
    const failure = new Error(message);
    failure.code = error?.context?.status === 409 ? "INSUFFICIENT_REWARIO_CREDIT" : "VTU_PURCHASE_FAILED";
    throw failure;
  }
  if (data?.success !== true || !data.data?.transaction_id || !data.data?.status) {
    throw new Error(data?.message || "The provider has not confirmed this purchase.");
  }
  return data.data;
}
