const SAFE_FALLBACK = "Something went wrong. Please try again.";
const PUBLIC_MESSAGES = new Map([["invalid_login","Your sign-in details could not be verified."],["session_expired","Your session has expired. Please sign in again."],["network_error","We could not reach Rewario. Check your connection and try again."],["rate_limited","Too many attempts. Please wait a moment and try again."]]);
export function getPublicErrorMessage(error, fallback = SAFE_FALLBACK) {
  const code = typeof error === "string" ? error : error && typeof error.code === "string" ? error.code : "";
  return PUBLIC_MESSAGES.get(code) || fallback;
}
export function showStatusMessage(element, message, options = {}) {
  if (!element) return false;
  element.textContent = String(message || SAFE_FALLBACK);
  element.hidden = false;
  if (options.kind) element.dataset.kind = options.kind; else delete element.dataset.kind;
  return true;
}
