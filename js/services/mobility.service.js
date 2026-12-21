import { getProviderStatus } from "../providers/provider-registry.js";
const PHONE = /^(?:\+234|0)[789][01]\d{8}$/;
function textValue(value, field, max = 160) {
  if (typeof value !== "string" || value.trim().length < 2 || value.trim().length > max) throw new TypeError("Enter a valid " + field + ".");
  return value.trim();
}
export function getMobilityGiftServiceStatus() {
  const provider = getProviderStatus("mobility");
  return Object.freeze({ available: provider.enabled, status: provider.status, providerConfigured: provider.enabled });
}
export function validateMobilityGiftRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Ride gift details are required.");
  const phone = String(input.recipientPhone || "").replace(/[\s()-]/g, "");
  if (!PHONE.test(phone)) throw new TypeError("Enter a valid Nigerian recipient phone number.");
  const amountNaira = input.amountNaira;
  if (!Number.isSafeInteger(amountNaira) || amountNaira < 500 || amountNaira > 500000) throw new TypeError("Ride gift amount must be between ₦500 and ₦500,000.");
  return Object.freeze({ recipientPhone: phone.startsWith("0") ? "+234" + phone.slice(1) : phone, pickupCity: textValue(input.pickupCity, "pickup city"), destinationCity: textValue(input.destinationCity, "destination city"), amountNaira, senderMessage: typeof input.senderMessage === "string" ? input.senderMessage.trim().slice(0,2000) : "" });
}
export async function requestMobilityGiftQuote(input) {
  validateMobilityGiftRequest(input);
  const error = new Error("Ride-fare gifts are not available to book yet.");
  error.code = "MOBILITY_PROVIDER_NOT_CONFIGURED";
  error.status = "unavailable";
  throw error;
}
