import { invokeAuthenticatedFunction } from "./edge-functions.js";

export async function askCustomerIntelligence(requestText) {
  if (typeof requestText !== "string") {
    throw new TypeError("Describe what you need help with.");
  }
  const request = requestText.trim();
  if (!request || request.length > 500) {
    throw new TypeError("Enter a request of up to 500 characters.");
  }
  const result = await invokeAuthenticatedFunction("rewario-intelligence-customer", {
    request_text: request,
  });
  if (!result || typeof result !== "object" || !result.decision || typeof result.decision.status !== "string") {
    throw new Error("Rewario Intelligence returned an invalid response.");
  }
  if (result.decision.status === "routed" && result.decision.task?.key === "gift_guidance" && result.advice?.advisoryOnly !== true) {
    throw new Error("Gift guidance could not be verified.");
  }
  if (result.decision.status === "routed" && result.decision.task?.key === "surprise_guidance" && result.advice?.advisoryOnly !== true) {
    throw new Error("Surprises guidance could not be verified.");
  }
  if (result.decision.status === "routed" && result.decision.task?.key === "gift_status_explanation" && !Array.isArray(result.records)) {
    throw new Error("Gift status information was incomplete.");
  }
  if (result.decision.status === "routed" && result.decision.task?.key === "service_status_explanation" && !Array.isArray(result.records)) {
    throw new Error("Transaction information was incomplete.");
  }
  return result;
}
