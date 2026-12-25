/** Product-specific gifting requires an explicit gift-to-product redemption restriction. */
export function getGiftThisServiceStatus() {
  return Object.freeze({ status: "awaiting_product_restriction_api", available: false });
}
export function validateGiftThisRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Choose a product to gift.");
  const productId = input.productId;
  if (typeof productId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(productId)) throw new TypeError("Choose a valid Marketplace product.");
  return Object.freeze({ productId });
}
export async function createGiftThisDraft(input) {
  validateGiftThisRequest(input);
  const error = new Error("This product cannot be sent as a restricted gift just yet.");
  error.code = "GIFT_PRODUCT_RESTRICTION_NOT_AVAILABLE";
  error.status = "unavailable";
  throw error;
}
