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

/** Public, published inner-card designs. Envelope artwork is fixed separately. */
export async function listDigitalGiftCardDesigns() {
  const supabase = getSupabaseClient();
  const [designsResult, categoriesResult] = await Promise.all([
    supabase.from("gift_card_designs")
      .select("id,design_code,design_name,design_description,design_version,aspect_ratio,layout_config,theme_config,typography_config,decoration_config,is_premium,is_featured,display_order,category:gift_design_categories(category_code,category_name)")
      .contains("supported_contexts", ["digital_gift"])
      .eq("is_active", true).eq("publication_status", "published")
      .order("display_order", { ascending: true }).limit(500),
    supabase.from("gift_design_categories")
      .select("id,category_code,category_name,display_order")
      .eq("is_active", true).order("display_order", { ascending: true })
  ]);
  if (designsResult.error || categoriesResult.error) {
    throw new Error("The Rewario card collection could not be loaded.");
  }
  return { designs: designsResult.data || [], categories: categoriesResult.data || [] };
}

/** Digital gift redemption catalogue is separate from the Surprises supplier marketplace. */
export async function listGiftRedemptionCatalogue(location) {
  if (!location || typeof location.state !== "string" || typeof location.city !== "string") {
    throw new TypeError("Enter the recipient location before loading network redemption choices.");
  }
  const functionName = "list-gift-redemption-catalogue?country_code=" + encodeURIComponent(location.countryCode || "NG") +
    "&state=" + encodeURIComponent(location.state) + "&city=" + encodeURIComponent(location.city);
  const { data, error } = await getSupabaseClient().functions.invoke(functionName, { method: "GET" });
  if (error) {
    let message = "The merchant and partner redemption collection could not be loaded.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Keep safe fallback. */ }
    }
    throw new Error(message);
  }
  if (data?.success !== true || !data.data || !Array.isArray(data.data.merchant_items) ||
      !Array.isArray(data.data.partner_services) || !Array.isArray(data.data.value_services) || data.data.coverage?.network_available !== true) {
    throw new Error(data?.message || "The digital gift redemption collection returned an invalid response.");
  }
  return data.data;
}


/** Check the recipient's city against active, verified, gift-eligible merchant locations. */
export async function checkGiftRedemptionCoverage(location) {
  if (!location || typeof location.state !== "string" || typeof location.city !== "string") {
    throw new TypeError("Enter the recipient's state and city before checking redemption availability.");
  }
  const { data, error } = await getSupabaseClient().functions.invoke("check-gift-redemption-coverage", {
    body: { country_code: location.countryCode || "NG", state: location.state, city: location.city },
  });
  if (error) {
    let message = "Rewario could not confirm merchant coverage in that location.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Keep safe fallback. */ }
    }
    throw new Error(message);
  }
  if (data?.success !== true || data?.data?.network_available !== true) {
    throw new Error(data?.message || "No eligible Rewario redemption merchants are currently available in the network.");
  }
  return data.data;
}
