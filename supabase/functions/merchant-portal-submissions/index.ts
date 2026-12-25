import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "merchant-portal-submissions", limit: 40, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STORE_REFERENCE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
const AVAILABILITY = new Set(["available", "limited", "out_of_stock", "preorder", "made_to_order", "unknown"]);
const FULFILMENT = new Set(["delivery", "collection"]);

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > 8192) { await reader.cancel(); return null; }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}
function cleanText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const result = value.trim().replace(/\s+/g, " ");
  return result.length >= min && result.length <= max && !/[\u0000-\u001f\u007f]/.test(result) ? result : null;
}
async function sha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (item) => item.toString(16).padStart(2, "0")).join("");
}
function first(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return value[0] && typeof value[0] === "object" ? value[0] as Record<string, unknown> : null;
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}
function validModes(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 2 &&
    value.every((item) => typeof item === "string" && FULFILMENT.has(item)) &&
    new Set(value).size === value.length;
}
function validPrice(value: unknown): number {
  const price = typeof value === "number" && Number.isSafeInteger(value) ? value :
    typeof value === "string" && /^\d{1,16}$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(price) && price > 0 && price <= 9007199254740991 ? price : NaN;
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

  if (request.method === "GET") {
    const params = new URL(request.url).searchParams;
    const merchantId = params.get("merchantId") ?? "";
    const stateId = params.get("stateId") ?? "";
    if (!UUID.test(merchantId) || (stateId && !UUID.test(stateId))) {
      return badRequestResponse("A valid merchant and optional state are required.", { requestId: context.requestId });
    }
    const membershipResult = await service.from("marketplace_merchant_memberships")
      .select("id,merchant_id,member_role,membership_status")
      .eq("merchant_id", merchantId).eq("user_id", user.id).eq("membership_status", "active").maybeSingle();
    if (membershipResult.error) throw new Error("Merchant membership could not be checked.");
    const membership = membershipResult.data;
    if (!membership) return forbiddenResponse("You do not have active access to this merchant.", { requestId: context.requestId });
    const canStore = ["merchant_owner", "merchant_admin", "store_manager"].includes(membership.member_role);
    const canList = ["merchant_owner", "merchant_admin", "catalog_manager"].includes(membership.member_role);
    const countryResult = await service.from("countries").select("id").eq("iso2", "NG").eq("is_active", true).maybeSingle();
    if (countryResult.error || !countryResult.data) throw new Error("Nigerian location options could not be loaded.");
    const [stateResult, productResult, merchantResult] = await Promise.all([
      service.from("states").select("id,code,name").eq("country_id", countryResult.data.id).eq("is_active", true).order("name").limit(100),
      canList ? service.from("marketplace_products").select("id,product_name,product_slug,is_gift_eligible")
        .eq("product_status", "published").eq("is_marketplace_eligible", true).order("product_name").limit(500) :
        Promise.resolve({ data: [], error: null }),
      service.from("marketplace_merchants").select("id,merchant_status,verification_status,agreement_status")
        .eq("id", merchantId).maybeSingle(),
    ]);
    if (stateResult.error || productResult.error || merchantResult.error) throw new Error("Merchant submission options could not be loaded.");
    if (!merchantResult.data || merchantResult.data.merchant_status !== "active" ||
      merchantResult.data.verification_status !== "verified" || merchantResult.data.agreement_status !== "signed") {
      return badRequestResponse("This merchant is not currently eligible to submit store or listing changes.", { requestId: context.requestId });
    }
    const states = stateResult.data ?? [];
    let cities: Record<string, unknown>[] = [];
    if (stateId) {
      if (!states.some((item) => item.id === stateId)) return badRequestResponse("Choose an active Nigerian state.", { requestId: context.requestId });
      const cityResult = await service.from("cities").select("id,name,state_id")
        .eq("state_id", stateId).eq("is_active", true).order("name").limit(1200);
      if (cityResult.error) throw new Error("City options could not be loaded.");
      cities = cityResult.data ?? [];
    }
    return successResponse({
      merchantId, membershipId: membership.id, role: membership.member_role,
      states, cities, products: productResult.data ?? [],
      capabilities: { manageStores: canStore, manageListings: canList, approveOrPublish: false },
    }, "Merchant submission options loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const body = await readBody(request);
  if (!body || typeof body.action !== "string") return badRequestResponse("A valid merchant submission action is required.", { requestId: context.requestId });
  const merchantId = typeof body.merchantId === "string" ? body.merchantId : "";
  if (!UUID.test(merchantId)) return badRequestResponse("A valid merchant ID is required.", { requestId: context.requestId });
  const membershipResult = await service.from("marketplace_merchant_memberships")
    .select("id,merchant_id,member_role,membership_status")
    .eq("merchant_id", merchantId).eq("user_id", user.id).eq("membership_status", "active").maybeSingle();
  if (membershipResult.error) throw new Error("Merchant membership could not be checked.");
  const membership = membershipResult.data;
  if (!membership) return forbiddenResponse("You do not have active access to this merchant.", { requestId: context.requestId });

  let rpc = "";
  let args: Record<string, unknown> = {
    p_actor_user_id: user.id, p_membership_id: membership.id, p_request_id: context.requestId,
  };
  let idempotent = false;

  if (body.action === "store_create") {
    if (!["merchant_owner", "merchant_admin", "store_manager"].includes(membership.member_role)) {
      return forbiddenResponse("Your merchant role cannot submit store locations.", { requestId: context.requestId });
    }
    const reference = typeof body.storeReference === "string" ? body.storeReference.trim().toUpperCase() : "";
    const name = cleanText(body.storeName, 2, 160);
    const address1 = cleanText(body.addressLine1, 4, 250);
    const address2 = body.addressLine2 ? cleanText(body.addressLine2, 1, 250) : null;
    const cityId = typeof body.cityId === "string" ? body.cityId : "";
    const postal = body.postalCode ? cleanText(body.postalCode, 1, 20) : null;
    const phone = body.publicPhone ? cleanText(body.publicPhone, 7, 30) : null;
    const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
    if (!STORE_REFERENCE.test(reference) || !name || !address1 || !UUID.test(cityId) ||
      (body.addressLine2 && !address2) || (body.postalCode && !postal) || (body.publicPhone && !phone) || !UUID.test(key)) {
      return badRequestResponse("Enter valid store details and a valid Idempotency-Key.", { requestId: context.requestId });
    }
    const payload = { merchantId, reference, name, address1, address2, cityId, postal, phone };
    rpc = "submit_marketplace_merchant_store_atomic";
    args = { ...args, p_idempotency_key: key, p_payload_hash: await sha256(payload),
      p_store_reference: reference, p_store_name: name, p_address_line_1: address1,
      p_address_line_2: address2, p_city_id: cityId, p_postal_code: postal, p_public_phone: phone };
    idempotent = true;
  } else if (body.action === "store_update") {
    if (!["merchant_owner", "merchant_admin", "store_manager"].includes(membership.member_role)) {
      return forbiddenResponse("Your merchant role cannot update store locations.", { requestId: context.requestId });
    }
    const storeId = typeof body.storeId === "string" ? body.storeId : "";
    const name = cleanText(body.storeName, 2, 160);
    const address1 = cleanText(body.addressLine1, 4, 250);
    const address2 = body.addressLine2 ? cleanText(body.addressLine2, 1, 250) : null;
    const cityId = typeof body.cityId === "string" ? body.cityId : "";
    const postal = body.postalCode ? cleanText(body.postalCode, 1, 20) : null;
    const phone = body.publicPhone ? cleanText(body.publicPhone, 7, 30) : null;
    const expected = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
    if (!UUID.test(storeId) || !name || !address1 || !UUID.test(cityId) ||
      !Number.isFinite(Date.parse(expected)) || (body.addressLine2 && !address2) ||
      (body.postalCode && !postal) || (body.publicPhone && !phone)) {
      return badRequestResponse("Enter valid store update details.", { requestId: context.requestId });
    }
    rpc = "update_marketplace_merchant_store_by_member_atomic";
    args = { ...args, p_store_id: storeId, p_store_name: name, p_address_line_1: address1,
      p_address_line_2: address2, p_city_id: cityId, p_postal_code: postal,
      p_public_phone: phone, p_expected_updated_at: expected };
  } else if (body.action === "listing_create") {
    if (!["merchant_owner", "merchant_admin", "catalog_manager"].includes(membership.member_role)) {
      return forbiddenResponse("Your merchant role cannot submit product listings.", { requestId: context.requestId });
    }
    const storeId = typeof body.storeId === "string" ? body.storeId : "";
    const productId = typeof body.productId === "string" ? body.productId : "";
    const price = validPrice(body.retailPriceMinor);
    const availability = typeof body.availabilityStatus === "string" ? body.availabilityStatus : "";
    const modes = body.fulfilmentModes;
    const gift = body.giftOrderSupported;
    const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
    if (!UUID.test(storeId) || !UUID.test(productId) || !Number.isSafeInteger(price) ||
      !AVAILABILITY.has(availability) || !validModes(modes) || typeof gift !== "boolean" || !UUID.test(key)) {
      return badRequestResponse("Enter valid retail price, product, availability and fulfilment details.", { requestId: context.requestId });
    }
    const payload = { merchantId, storeId, productId, price, availability, modes, gift };
    rpc = "submit_marketplace_merchant_listing_atomic";
    args = { ...args, p_idempotency_key: key, p_payload_hash: await sha256(payload),
      p_store_id: storeId, p_product_id: productId, p_retail_price_minor: price,
      p_availability_status: availability, p_fulfilment_modes: modes, p_gift_order_supported: gift };
    idempotent = true;
  } else if (body.action === "listing_update") {
    if (!["merchant_owner", "merchant_admin", "catalog_manager"].includes(membership.member_role)) {
      return forbiddenResponse("Your merchant role cannot update product listings.", { requestId: context.requestId });
    }
    const listingId = typeof body.listingId === "string" ? body.listingId : "";
    const price = validPrice(body.retailPriceMinor);
    const availability = typeof body.availabilityStatus === "string" ? body.availabilityStatus : "";
    const modes = body.fulfilmentModes;
    const gift = body.giftOrderSupported;
    const expected = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
    if (!UUID.test(listingId) || !Number.isSafeInteger(price) || !AVAILABILITY.has(availability) ||
      !validModes(modes) || typeof gift !== "boolean" || !Number.isFinite(Date.parse(expected))) {
      return badRequestResponse("Enter valid retail listing update details.", { requestId: context.requestId });
    }
    rpc = "update_marketplace_merchant_listing_by_member_atomic";
    args = { ...args, p_listing_id: listingId, p_retail_price_minor: price,
      p_availability_status: availability, p_fulfilment_modes: modes,
      p_gift_order_supported: gift, p_expected_updated_at: expected };
  } else {
    return badRequestResponse("Unsupported merchant submission action.", { requestId: context.requestId });
  }

  const result = await service.rpc(rpc, args);
  if (result.error) {
    if (result.error.code === "22023") return badRequestResponse("The merchant, store, product or submission details are not eligible. Refresh the workspace and check current status.", { requestId: context.requestId });
    if (result.error.code === "42501") return forbiddenResponse("Your merchant role is not authorised for this submission.", { requestId: context.requestId });
    if (result.error.code === "40001" || result.error.code === "23505") return conflictResponse("The record changed or another submission completed first. Refresh the merchant workspace and retry.", { requestId: context.requestId });
    throw new Error("The merchant submission could not be completed.");
  }
  const record = first(result.data);
  if (!record) throw new Error("The merchant submission returned an invalid result.");
  const created = record.created === true;
  return successResponse({ result: record, created }, "Merchant changes submitted to Rewario for review.", {
    requestId: context.requestId, cacheControl: "no-store",
    status: idempotent && !created ? 200 : idempotent ? 201 : 200,
  });
}, { functionName: "merchant-portal-submissions", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
