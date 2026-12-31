import { getProviderStatus } from "../providers/provider-registry.js";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function textValue(value, field, max = 120) {
  if (typeof value !== "string" || value.trim().length < 2 || value.trim().length > max) throw new TypeError("Enter a valid " + field + ".");
  return value.trim();
}
function futureDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) throw new TypeError("Choose a valid travel date.");
  const parsed = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0,10) !== value || parsed < Date.parse(new Date().toISOString().slice(0,10) + "T00:00:00Z")) throw new TypeError("Travel date must be today or later.");
  return value;
}
export function getTravelGiftServiceStatus() {
  const provider = getProviderStatus("travel");
  return Object.freeze({ available: provider.enabled, status: provider.status, providerConfigured: provider.enabled });
}
export function validateTravelGiftRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Travel gift details are required.");
  const tripType = input.tripType || "one_way";
  if (!["one_way","return"].includes(tripType)) throw new TypeError("Choose a one-way or return journey.");
  const passengers = input.passengers ?? 1;
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > 8) throw new TypeError("Passenger count must be between 1 and 8.");
  const departureDate = futureDate(input.departureDate);
  const returnDate = tripType === "return" ? futureDate(input.returnDate) : null;
  if (returnDate && returnDate <= departureDate) throw new TypeError("Return date must be after departure date.");
  return Object.freeze({ tripType, origin: textValue(input.origin, "departure city"), destination: textValue(input.destination, "destination city"), departureDate, returnDate, passengers, passengerName: textValue(input.passengerName, "traveller name"), travelClass: ["economy","premium_economy","business","first"].includes(input.travelClass) ? input.travelClass : "economy", senderMessage: typeof input.senderMessage === "string" ? input.senderMessage.trim().slice(0,2000) : "" });
}
export async function requestTravelGiftQuote(input) {
  validateTravelGiftRequest(input);
  const error = new Error("Travel gifts are not available to book yet.");
  error.code = "TRAVEL_PROVIDER_NOT_CONFIGURED";
  error.status = "unavailable";
  throw error;
}
