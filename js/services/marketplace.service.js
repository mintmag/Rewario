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
