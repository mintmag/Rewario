import { invokeAuthenticatedFunction } from "./edge-functions.js";

export async function getConciergeAdvice(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Concierge details are required.");
  }
  const payload = {
    mode: input.mode,
    priority: input.priority || "not_sure",
    occasion: String(input.occasion || "").trim().slice(0, 80),
    relationship: String(input.relationship || "").trim().slice(0, 80),
    request_text: String(input.request_text || "").trim().slice(0, 500),
    recipient_interests: Array.isArray(input.recipient_interests)
      ? input.recipient_interests.slice(0, 8).map(value => String(value).trim().slice(0, 60)).filter(Boolean)
      : [],
    state: String(input.state || "").trim().slice(0, 80),
    city: String(input.city || "").trim().slice(0, 80),
  };
  if (input.budget_naira !== undefined && input.budget_naira !== null && String(input.budget_naira).trim()) {
    payload.budget_naira = String(input.budget_naira).replace(/,/g, "").trim();
  }
  const result = await invokeAuthenticatedFunction("rewario-concierge", payload);
  if (!result || !Array.isArray(result.recommendations) || !Array.isArray(result.limitations) ||
      typeof result.headline !== "string" || result.advisoryOnly !== true) {
    throw new Error("The Concierge returned an invalid response.");
  }
  return result;
}
