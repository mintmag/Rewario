/** Gift Circle / Ajo is intentionally outside the current Rewario launch scope. */
export function getGiftCircleServiceStatus() {
  return Object.freeze({ status: "deferred", available: false, reason: "Gift Circle is not part of the current launch scope." });
}
export async function createGiftCircle() {
  const error = new Error("Gift Circle is not available at this time.");
  error.code = "GIFT_CIRCLE_DEFERRED";
  error.status = "unavailable";
  throw error;
}
export async function joinGiftCircle() {
  const error = new Error("Gift Circle is not available at this time.");
  error.code = "GIFT_CIRCLE_DEFERRED";
  error.status = "unavailable";
  throw error;
}
