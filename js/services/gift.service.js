import { getSupabaseClient } from "../supabase.js";
import { invokeAuthenticatedFunction } from "./edge-functions.js";
import { createIdempotencyKey } from "./payment-contract.js";

export function newGiftDraftIdempotencyKey() {
  return createIdempotencyKey("rewario-gift");
}

export async function createGiftDraft(payload, idempotencyKey) {
  if (!idempotencyKey) throw new TypeError("A gift draft idempotency key is required.");
  return invokeAuthenticatedFunction("create-gift", payload, idempotencyKey);
}

export async function listDigitalEnvelopeCatalogue() {
  const { data, error } = await getSupabaseClient().functions.invoke("list-digital-envelope-catalogue", { method: "GET" });
  if (error) {
    let message = "The envelope collection could not be loaded.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Keep the safe fallback. */ }
    }
    throw new Error(message);
  }
  if (data?.success !== true || !Array.isArray(data?.data?.designs)) {
    throw new Error(data?.message || "The envelope collection could not be loaded.");
  }
  return data.data.designs;
}


export async function listDigitalCardCatalogue() {
  const { data, error } = await getSupabaseClient().functions.invoke("list-digital-card-catalogue", { method: "GET" });
  if (error) {
    let message = "The Rewario card collection could not be loaded.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Keep the safe fallback. */ }
    }
    throw new Error(message);
  }
  if (data?.success !== true || !Array.isArray(data?.data?.designs)) {
    throw new Error(data?.message || "The Rewario card collection could not be loaded.");
  }
  return data.data.designs;
}

/** Obtain a trusted server-side quote for one digital gift composition. */
export async function quoteDigitalGiftComposition(composition) {
  if (!composition || typeof composition !== "object") throw new TypeError("A digital gift composition is required.");
  return invokeAuthenticatedFunction("quote-digital-gift-composition", { composition });
}

/** Create an unfunded draft and consume its quote atomically on the server. */
export async function createDigitalGiftDraftFromQuote(payload, idempotencyKey) {
  if (!idempotencyKey) throw new TypeError("A gift draft idempotency key is required.");
  return invokeAuthenticatedFunction("create-digital-gift-draft-from-quote", payload, idempotencyKey);
}
