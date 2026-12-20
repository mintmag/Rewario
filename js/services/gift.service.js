import { invokeAuthenticatedFunction } from "./edge-functions.js";
import { createIdempotencyKey } from "./payment-contract.js";

export function newGiftDraftIdempotencyKey() {
  return createIdempotencyKey("rewario-gift");
}

export async function createGiftDraft(payload, idempotencyKey) {
  if (!idempotencyKey) throw new TypeError("A gift draft idempotency key is required.");
  return invokeAuthenticatedFunction("create-gift", payload, idempotencyKey);
}
