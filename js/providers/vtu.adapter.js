import { getProviderStatus } from "./provider-registry.js";

const NETWORKS = new Set(["mtn", "airtel", "glo", "9mobile"]);

export function validateNigerianPhone(value) {
  const digits = String(value ?? "").replace(/[\s()-]/g, "");
  const normalized = digits.startsWith("+234") ? "0" + digits.slice(4) : digits;
  if (!/^0(?:70|80|81|90|91)\d{8}$/.test(normalized)) throw new TypeError("Enter a valid Nigerian mobile number.");
  return normalized;
}

export function validateAirtimeRequest(input) {
  if (!input || typeof input !== "object") throw new TypeError("A top-up request is required.");
  const network = String(input.network ?? "").toLowerCase();
  if (!NETWORKS.has(network)) throw new TypeError("Choose a supported Nigerian network.");
  const phone = validateNigerianPhone(input.phone);
  const amount = Number(input.amount);
  if (!Number.isSafeInteger(amount) || amount < 50 || amount > 500000) {
    throw new TypeError("Airtime amount must be between ₦50 and ₦500,000.");
  }
  return Object.freeze({ network, phone, amountMinor: amount * 100, currency: "NGN" });
}

export function validateDataRequest(input) {
  if (!input || typeof input !== "object") throw new TypeError("A data bundle request is required.");
  const network = String(input.network ?? "").toLowerCase();
  if (!NETWORKS.has(network)) throw new TypeError("Choose a supported Nigerian network.");
  const phone = validateNigerianPhone(input.phone);
  const bundleCode = String(input.bundleCode ?? "").trim();
  if (!/^[A-Za-z0-9_-]{2,60}$/.test(bundleCode)) throw new TypeError("Choose a valid data bundle.");
  return Object.freeze({ network, phone, bundleCode, currency: "NGN" });
}

/**
 * Deliberately fails closed. Real fulfilment must be implemented server-side
 * after provider approval, secret provisioning, webhook verification and
 * reconciliation are complete. The browser must never call a VTU vendor.
 */
export async function requestAirtimeTopup(input) {
  validateAirtimeRequest(input);
  const provider = getProviderStatus("vtu");
  if (!provider.enabled) {
    const error = new Error("Airtime top-up is being prepared. Rewario's VTU provider connection is awaiting approval.");
    error.code = "VTU_PROVIDER_NOT_CONFIGURED";
    error.status = "unavailable";
    throw error;
  }
  throw new Error("VTU fulfilment is server-only and has not been activated.");
}

export async function requestDataBundle(input) {
  validateDataRequest(input);
  const provider = getProviderStatus("vtu");
  if (!provider.enabled) {
    const error = new Error("Data bundle purchase is being prepared. Rewario's VTU provider connection is awaiting approval.");
    error.code = "VTU_PROVIDER_NOT_CONFIGURED";
    error.status = "unavailable";
    throw error;
  }
  throw new Error("VTU fulfilment is server-only and has not been activated.");
}
