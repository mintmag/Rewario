import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requireAnyPermission, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-merchant-store-listings", limit: 45, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
const AVAILABILITY = new Set(["available", "limited", "out_of_stock", "preorder", "made_to_order", "unknown"]);
const FULFILMENT = new Set(["delivery", "collection"]);

function first(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return value[0] && typeof value[0] === "object" ? value[0] as Record<string, unknown> : null;
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}
async function readBody(request: Request, maxBytes = 8192): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) { await reader.cancel(); return null; }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
async function digest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const result = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(result), (item) => item.toString(16).padStart(2, "0")).join("");
}
function cleanText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const result = value.trim().replace(/\s+/g, " ");
  return result.length >= min && result.length <= max && !/[\u0000-\u001f\u007f]/.test(result) ? result : null;
}
function roleSnapshot(authorization: Awaited<ReturnType<typeof getUserAuthorization>>): string {
  return authorization.isSuperAdmin ? "super_admin" :
    authorization.roles.map((role) => role.roleKey).sort().join(",") || "delegated_marketplace_operator";
}
function permissionFor(action: string): string | null {
  if (["store_create", "store_update"].includes(action)) return "manage_marketplace_stores";
  if (["store_review"].includes(action)) return "approve_marketplace_stores";
  if (["listing_create", "listing_update"].includes(action)) return "manage_marketplace_listings";
  if (["listing_review"].includes(action)) return "approve_marketplace_listings";
  return null;
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const snapshot = roleSnapshot(authorization);

  if (request.method === "GET") {
    await requireAnyPermission(user.id, [
      "manage_marketplace_stores", "approve_marketplace_stores",
      "manage_marketplace_listings", "approve_marketplace_listings",
    ], service, { scopeType: "global", scopeId: "*" });

    const params = new URL(request.url).searchParams;
    const merchantId = params.get("merchantId") ?? "";
    const storeId = params.get("storeId") ?? "";
    const stateId = params.get("stateId") ?? "";
    if ((merchantId && !UUID.test(merchantId)) || (storeId && !UUID.test(storeId)) || (stateId && !UUID.test(stateId))) {
      return badRequestResponse("The merchant or store filter is invalid.", { requestId: context.requestId });
    }

    let merchantQuery = service.from("marketplace_merchants")
      .select("id,merchant_reference,public_display_name,legal_business_name,verification_status,agreement_status,merchant_status")
      .eq("merchant_status", "active").eq("verification_status", "verified").eq("agreement_status", "signed")
      .order("public_display_name", { ascending: true }).limit(300);
    if (merchantId) merchantQuery = merchantQuery.eq("id", merchantId);
    const countryResult = await service.from("countries").select("id").eq("iso2", "NG").eq("is_active", true).maybeSingle();
    if (countryResult.error || !countryResult.data) throw new Error("Nigerian location options could not be loaded.");
    const [merchantResult, productResult, stateResult] = await Promise.all([
      merchantQuery,
      service.from("marketplace_products")
        .select("id,product_name,product_slug,is_gift_eligible")
        .eq("product_status", "published").eq("is_marketplace_eligible", true)
        .order("product_name", { ascending: true }).limit(500),
      service.from("states").select("id,code,name")
        .eq("country_id", countryResult.data.id).eq("is_active", true).order("name", { ascending: true }).limit(100),
    ]);
    if (merchantResult.error || productResult.error || stateResult.error) throw new Error("The store and listing workspace could not be loaded.");
    const merchants = merchantResult.data ?? [];
    const merchantIds = merchants.map((item) => item.id);
    let stores: Record<string, unknown>[] = [];
    if (merchantIds.length) {
      let query = service.from("marketplace_merchant_stores")
        .select("id,merchant_id,store_reference,store_name,address_line_1,address_line_2,city_id,postal_code,public_phone,store_status,created_at,updated_at")
        .in("merchant_id", merchantIds).order("updated_at", { ascending: false }).limit(500);
      if (storeId) query = query.eq("id", storeId);
      const result = await query;
      if (result.error) throw new Error("Merchant stores could not be loaded.");
      stores = result.data ?? [];
    }
    const storeIds = stores.map((item) => item.id as string);
    let listings: Record<string, unknown>[] = [];
    if (storeIds.length) {
      const result = await service.from("marketplace_merchant_product_listings")
        .select("id,store_id,product_id,listing_reference,retail_price_minor,currency_code,availability_status,fulfilment_modes,gift_order_supported,listing_status,price_checked_at,availability_checked_at,valid_until,created_at,updated_at")
        .in("store_id", storeIds).order("updated_at", { ascending: false }).limit(1500);
      if (result.error) throw new Error("Merchant retail listings could not be loaded.");
      listings = result.data ?? [];
    }
    const cityIds = [...new Set(stores.map((item) => item.city_id as string))];
    const states = stateResult.data ?? [];
    let cities: Record<string, unknown>[] = [];
    if (stateId) {
      if (!states.some((item) => item.id === stateId)) return badRequestResponse("Choose an active Nigerian state.", { requestId: context.requestId });
      const result = await service.from("cities").select("id,name,state_id").eq("state_id", stateId).eq("is_active", true).order("name", { ascending: true }).limit(1200);
      if (result.error) throw new Error("Nigerian city options could not be loaded.");
      cities = result.data ?? [];
    } else if (cityIds.length) {
      const result = await service.from("cities").select("id,name,state_id").in("id", cityIds).limit(500);
      if (result.error) throw new Error("Merchant store city details could not be loaded.");
      cities = result.data ?? [];
    }
    return successResponse({
      merchants, stores, listings, products: productResult.data ?? [], states, cities,
      capabilities: {
        store_create: authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace_stores"),
        store_update: authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace_stores"),
        store_review: authorization.isSuperAdmin || authorization.permissions.includes("approve_marketplace_stores"),
        listing_create: authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace_listings"),
        listing_update: authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace_listings"),
        listing_review: authorization.isSuperAdmin || authorization.permissions.includes("approve_marketplace_listings"),
      },
    }, "Merchant store and listing workspace loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const body = await readBody(request);
  if (!body || typeof body.action !== "string") return badRequestResponse("A valid store/listing action is required.", { requestId: context.requestId });
  const action = body.action;
  const permission = permissionFor(action);
  if (!permission) return badRequestResponse("The requested store/listing action is not supported.", { requestId: context.requestId });
  await requirePermission(user.id, permission, service, { scopeType: "global", scopeId: "*" });

  let rpc = "";
  let args: Record<string, unknown> = {
    p_admin_user_id: user.id,
    p_admin_role_snapshot: snapshot,
    p_request_id: context.requestId,
  };
  let idempotent = false;

  if (action === "store_create") {
    const merchantId = typeof body.merchantId === "string" ? body.merchantId : "";
    const reference = typeof body.storeReference === "string" ? body.storeReference.trim().toUpperCase() : "";
    const name = cleanText(body.storeName, 2, 160);
    const address1 = cleanText(body.addressLine1, 4, 250);
    const address2 = body.addressLine2 ? cleanText(body.addressLine2, 1, 250) : null;
    const cityId = typeof body.cityId === "string" ? body.cityId : "";
    const postal = body.postalCode ? cleanText(body.postalCode, 1, 20) : null;
    const phone = body.publicPhone ? cleanText(body.publicPhone, 7, 30) : null;
    const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
    if (!UUID.test(merchantId) || !KEY.test(reference) || !name || !address1 || !cityId || !UUID.test(cityId) ||
      (body.addressLine2 && !address2) || (body.postalCode && !postal) || (body.publicPhone && !phone) || !UUID.test(key)) {
      return badRequestResponse("Enter valid store details and a valid Idempotency-Key.", { requestId: context.requestId });
    }
    const payload = { merchantId, reference, name, address1, address2, cityId, postal, phone };
    rpc = "create_marketplace_merchant_store_atomic";
    args = { ...args, p_idempotency_key: key, p_payload_hash: await digest(payload), p_merchant_id: merchantId,
      p_store_reference: reference, p_store_name: name, p_address_line_1: address1,
      p_address_line_2: address2, p_city_id: cityId, p_postal_code: postal, p_public_phone: phone };
    idempotent = true;
  } else if (action === "store_update") {
    const storeId = typeof body.storeId === "string" ? body.storeId : "";
    const name = cleanText(body.storeName, 2, 160);
    const address1 = cleanText(body.addressLine1, 4, 250);
    const address2 = body.addressLine2 ? cleanText(body.addressLine2, 1, 250) : null;
    const cityId = typeof body.cityId === "string" ? body.cityId : "";
    const postal = body.postalCode ? cleanText(body.postalCode, 1, 20) : null;
    const phone = body.publicPhone ? cleanText(body.publicPhone, 7, 30) : null;
    if (!UUID.test(storeId) || !name || !address1 || !UUID.test(cityId) ||
      (body.addressLine2 && !address2) || (body.postalCode && !postal) || (body.publicPhone && !phone)) {
      return badRequestResponse("Enter valid store details.", { requestId: context.requestId });
    }
    rpc = "update_marketplace_merchant_store_atomic";
    args = { ...args, p_store_id: storeId, p_store_name: name, p_address_line_1: address1,
      p_address_line_2: address2, p_city_id: cityId, p_postal_code: postal, p_public_phone: phone };
  } else if (action === "store_review") {
    const storeId = typeof body.storeId === "string" ? body.storeId : "";
    const decision = typeof body.decision === "string" ? body.decision : "";
    const note = body.note === undefined || body.note === "" ? null : cleanText(body.note, 10, 1000);
    if (!UUID.test(storeId) || !["activate", "reject", "suspend", "close"].includes(decision) || (decision !== "activate" && !note)) {
      return badRequestResponse("Enter a valid store review decision and reason where required.", { requestId: context.requestId });
    }
    rpc = "review_marketplace_merchant_store_atomic";
    args = { ...args, p_store_id: storeId, p_decision: decision, p_review_note: note };
  } else if (action === "listing_create") {
    const storeId = typeof body.storeId === "string" ? body.storeId : "";
    const productId = typeof body.productId === "string" ? body.productId : "";
    const price = typeof body.retailPriceMinor === "number" && Number.isSafeInteger(body.retailPriceMinor) ? body.retailPriceMinor :
      typeof body.retailPriceMinor === "string" && /^\d{1,16}$/.test(body.retailPriceMinor) ? Number(body.retailPriceMinor) : NaN;
    const availability = typeof body.availabilityStatus === "string" ? body.availabilityStatus : "";
    const modes = Array.isArray(body.fulfilmentModes) ? body.fulfilmentModes : [];
    const gift = body.giftOrderSupported === true;
    const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
    if (!UUID.test(storeId) || !UUID.test(productId) || !Number.isSafeInteger(price) || price <= 0 || price > 9007199254740991 ||
      !AVAILABILITY.has(availability) || !modes.length || modes.length > 2 || modes.some((item) => typeof item !== "string" || !FULFILMENT.has(item)) ||
      !UUID.test(key) || typeof body.giftOrderSupported !== "boolean") {
      return badRequestResponse("Enter valid retail price, product, availability and fulfilment details.", { requestId: context.requestId });
    }
    const payload = { storeId, productId, price, availability, modes, gift };
    rpc = "create_marketplace_merchant_listing_atomic";
    args = { ...args, p_idempotency_key: key, p_payload_hash: await digest(payload), p_store_id: storeId,
      p_product_id: productId, p_retail_price_minor: price, p_availability_status: availability,
      p_fulfilment_modes: modes, p_gift_order_supported: gift };
    idempotent = true;
  } else if (action === "listing_update") {
    const listingId = typeof body.listingId === "string" ? body.listingId : "";
    const price = typeof body.retailPriceMinor === "number" && Number.isSafeInteger(body.retailPriceMinor) ? body.retailPriceMinor :
      typeof body.retailPriceMinor === "string" && /^\d{1,16}$/.test(body.retailPriceMinor) ? Number(body.retailPriceMinor) : NaN;
    const availability = typeof body.availabilityStatus === "string" ? body.availabilityStatus : "";
    const modes = Array.isArray(body.fulfilmentModes) ? body.fulfilmentModes : [];
    if (!UUID.test(listingId) || !Number.isSafeInteger(price) || price <= 0 || price > 9007199254740991 ||
      !AVAILABILITY.has(availability) || !modes.length || modes.length > 2 || modes.some((item) => typeof item !== "string" || !FULFILMENT.has(item)) ||
      typeof body.giftOrderSupported !== "boolean") {
      return badRequestResponse("Enter valid retail listing update details.", { requestId: context.requestId });
    }
    rpc = "update_marketplace_merchant_listing_atomic";
    args = { ...args, p_listing_id: listingId, p_retail_price_minor: price, p_availability_status: availability,
      p_fulfilment_modes: modes, p_gift_order_supported: body.giftOrderSupported };
  } else {
    const listingId = typeof body.listingId === "string" ? body.listingId : "";
    const decision = typeof body.decision === "string" ? body.decision : "";
    const note = body.note === undefined || body.note === "" ? null : cleanText(body.note, 10, 1000);
    if (!UUID.test(listingId) || !["publish", "reject", "suspend", "archive"].includes(decision) || (decision !== "publish" && !note)) {
      return badRequestResponse("Enter a valid listing review decision and reason where required.", { requestId: context.requestId });
    }
    rpc = "review_marketplace_merchant_listing_atomic";
    args = { ...args, p_listing_id: listingId, p_decision: decision, p_review_note: note };
  }

  const result = await service.rpc(rpc, args);
  if (result.error) {
    if (result.error.code === "22023") return badRequestResponse("The merchant, store or listing is not eligible for this action. Refresh the workspace and check its current status.", { requestId: context.requestId });
    if (result.error.code === "23505") return conflictResponse("A matching store or listing already exists, or another operation completed first. Refresh the workspace.", { requestId: context.requestId });
    throw new Error("The merchant store/listing action could not be completed.");
  }
  const record = first(result.data);
  if (!record) throw new Error("The store/listing action returned an invalid result.");
  const created = record.created === true;
  return successResponse({ result: record, created }, "Merchant store/listing action completed.", {
    requestId: context.requestId, cacheControl: "no-store",
    status: idempotent && !created ? 200 : idempotent ? 201 : 200,
  });
}, { functionName: "admin-merchant-store-listings", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
