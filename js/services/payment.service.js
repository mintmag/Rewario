import { invokeAuthenticatedFunction } from "./edge-functions.js";
import { createIdempotencyKey, isSafeCheckoutUrl } from "./payment-contract.js";

export function newPaymentIdempotencyKey() {
  return createIdempotencyKey("rewario-payment");
}

export async function createGiftPayment({ giftId, paymentMethod = "card", provider = "paystack", idempotencyKey }) {
  if (typeof giftId !== "string" || !giftId) throw new TypeError("A gift ID is required.");
  if (!idempotencyKey) throw new TypeError("A payment idempotency key is required.");
  const data = await invokeAuthenticatedFunction("create-payment", {
    gift_id: giftId,
    payment_method: paymentMethod,
    provider,
  }, idempotencyKey);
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
