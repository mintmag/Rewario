import { invokeAuthenticatedFunction } from "./edge-functions.js";
import { createIdempotencyKey, isSafeCheckoutUrl } from "./payment-contract.js";

export function newPaymentIdempotencyKey() {
  return createIdempotencyKey("rewario-payment");
}

/**
 * Omit provider to let the server resolve the configured primary gateway.
 * Explicit provider selection is reserved for a gateway route that is enabled
 * for this country, currency and payment method.
 */
export async function createGiftPayment({ giftId, paymentMethod = "card", provider = null, idempotencyKey }) {
  if (typeof giftId !== "string" || !giftId) throw new TypeError("A gift ID is required.");
  if (!idempotencyKey) throw new TypeError("A payment idempotency key is required.");
  const request = { gift_id: giftId, payment_method: paymentMethod };
  if (provider !== null && provider !== undefined) request.provider = provider;
  const data = await invokeAuthenticatedFunction("create-payment", request, idempotencyKey);
  if (!isSafeCheckoutUrl(data.checkout_url, data.provider)) {
    throw new Error("The payment provider returned an unsafe checkout address.");
  }
  return data;
}

export async function verifyGiftPayment(paymentTransactionId) {
  if (typeof paymentTransactionId !== "string" || !paymentTransactionId) {
    throw new TypeError("A payment transaction ID is required.");
  }
  return invokeAuthenticatedFunction("verify-payment", {
    payment_transaction_id: paymentTransactionId,
  });
}
