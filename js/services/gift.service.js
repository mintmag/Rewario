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


export async function listGiftCardCatalogue({ q = "", category = "", offset = 0 } = {}) {
  const queryParams = {
    q: String(q).slice(0, 80),
    category: String(category).slice(0, 80),
    offset: String(Math.max(0, Number(offset) || 0)),
  };
  const { data, error } = await getSupabaseClient().functions.invoke("list-gift-card-catalogue", {
    method: "GET",
    queryParams,
  });
  if (error) {
    let message = "The card collection could not be loaded.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Keep the safe fallback. */ }
    }
    throw new Error(message);
  }
  if (data?.success !== true || !Array.isArray(data?.data?.designs) || !Array.isArray(data?.data?.categories)) {
    throw new Error(data?.message || "The card collection could not be loaded.");
  }
  return data.data;
}
