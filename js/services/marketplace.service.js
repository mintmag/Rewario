import { getRuntimeConfig } from "../config.js";

export async function listMarketplaceCatalogue({ search = "", category = "", offset = 0 } = {}) {
  if (typeof search !== "string" || search.length > 80 ||
      typeof category !== "string" || category.length > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10000) {
    throw new TypeError("Invalid marketplace search.");
  }
  const config = getRuntimeConfig();
  const origin = new URL(config.supabaseUrl);
  if (origin.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(origin.hostname)) {
    throw new Error("The marketplace connection is not secure.");
  }
  const url = new URL("/functions/v1/list-marketplace-catalogue", origin.origin);
  if (search.trim()) url.searchParams.set("q", search.trim());
  if (category) url.searchParams.set("category", category);
  url.searchParams.set("offset", String(offset));
  const response = await fetch(url.href, {
    method: "GET",
    headers: { apikey: config.supabasePublishableKey, Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
  });
  let payload;
  try { payload = await response.json(); } catch {
    throw new Error("The marketplace returned an unreadable response.");
  }
  if (!response.ok || payload?.success !== true ||
      !Array.isArray(payload?.data?.products) || !Array.isArray(payload?.data?.categories)) {
    throw new Error(payload?.message || "The marketplace could not be loaded.");
  }
  return payload.data;
}


export async function listMarketplaceProductStores({ productId, stateCode = "", cityId = "" } = {}) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof productId !== "string" || !uuid.test(productId) ||
      typeof stateCode !== "string" || (stateCode && !/^NG-[A-Z]{2}$/.test(stateCode)) ||
      typeof cityId !== "string" || (cityId && !uuid.test(cityId)) || (cityId && !stateCode)) {
    throw new TypeError("Choose a valid product and Nigerian location.");
  }
  const config = getRuntimeConfig();
  const origin = new URL(config.supabaseUrl);
  if (origin.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(origin.hostname)) {
    throw new Error("The marketplace connection is not secure.");
  }
  const url = new URL("/functions/v1/list-marketplace-product-stores", origin.origin);
  url.searchParams.set("product_id", productId);
  if (stateCode) url.searchParams.set("state_code", stateCode);
  if (cityId) url.searchParams.set("city_id", cityId);
  const response = await fetch(url.href, {
    method: "GET",
    headers: { apikey: config.supabasePublishableKey, Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
  });
  let payload;
  try { payload = await response.json(); } catch {
    throw new Error("Merchant availability returned an unreadable response.");
  }
  if (!response.ok || payload?.success !== true ||
      !Array.isArray(payload?.data?.locations?.states) ||
      !Array.isArray(payload?.data?.locations?.cities) ||
      !Array.isArray(payload?.data?.stores)) {
    throw new Error(payload?.message || "Merchant availability could not be loaded.");
  }
  return payload.data;
}
