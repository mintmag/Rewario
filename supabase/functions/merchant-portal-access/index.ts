import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "merchant-portal-access", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{40,64}$/;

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
      if (total > 2048) { await reader.cancel(); return null; }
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
async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (item) => item.toString(16).padStart(2, "0")).join("");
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

  if (request.method === "POST") {
    const value = await readBody(request);
    const token = typeof value?.invitationToken === "string" ? value.invitationToken.trim() : "";
    if (!TOKEN.test(token)) return badRequestResponse("Enter the secure merchant invitation token.", { requestId: context.requestId });
    const result = await service.rpc("accept_marketplace_merchant_invitation_atomic", {
      p_user_id: user.id, p_token_hash: await sha256(token), p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "22023") return badRequestResponse("This invitation is invalid, expired, revoked, or does not match the verified email on your signed-in account.", { requestId: context.requestId });
      if (result.error.code === "23505") return conflictResponse("This account already has a merchant membership or the merchant already has an owner. Contact the merchant owner or Rewario support.", { requestId: context.requestId });
      throw new Error("The merchant invitation could not be accepted.");
    }
    const record = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!record?.membership_id || !record?.merchant_id) throw new Error("The merchant invitation response was invalid.");
    return successResponse({
      membership: { id: record.membership_id, merchantId: record.merchant_id, role: record.member_role, status: record.membership_status },
      created: record.created === true,
    }, record.created ? "Merchant invitation accepted. Your portal access is active." : "This invitation was already accepted by your account.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  const requestedMerchantId = new URL(request.url).searchParams.get("merchantId") ?? "";
  if (requestedMerchantId && !UUID.test(requestedMerchantId)) {
    return badRequestResponse("The merchant selection is invalid.", { requestId: context.requestId });
  }
  const membershipQuery = service.from("marketplace_merchant_memberships")
    .select("id,merchant_id,member_email,member_role,membership_status,accepted_at")
    .eq("user_id", user.id).eq("membership_status", "active").order("accepted_at", { ascending: false }).limit(50);
  const membershipResult = requestedMerchantId ? await membershipQuery.eq("merchant_id", requestedMerchantId) : await membershipQuery;
  if (membershipResult.error) throw new Error("Your merchant portal memberships could not be loaded.");
  const memberships = membershipResult.data ?? [];
  const merchantIds = memberships.map((item) => item.merchant_id);
  let merchants: Record<string, unknown>[] = [];
  if (merchantIds.length) {
    const result = await service.from("marketplace_merchants")
      .select("id,merchant_reference,public_display_name,public_description,public_website_url,verification_status,agreement_status,merchant_status")
      .in("id", merchantIds).limit(50);
    if (result.error) throw new Error("Your merchant account details could not be loaded.");
    merchants = result.data ?? [];
  }
  if (!requestedMerchantId) {
    return successResponse({ memberships, merchants }, "Your merchant portal accounts loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }
  const membership = memberships.find((item) => item.merchant_id === requestedMerchantId);
  const merchant = merchants.find((item) => item.id === requestedMerchantId);
  if (!membership || !merchant) return badRequestResponse("You do not have active access to this merchant account.", { requestId: context.requestId });
  if (merchant.merchant_status !== "active" || merchant.verification_status !== "verified" || merchant.agreement_status !== "signed") {
    return badRequestResponse("This merchant account is not currently eligible for portal operations. Contact Rewario support.", { requestId: context.requestId });
  }
  const storesResult = await service.from("marketplace_merchant_stores")
    .select("id,store_reference,store_name,address_line_1,address_line_2,city_id,postal_code,public_phone,store_status,created_at,updated_at")
    .eq("merchant_id", requestedMerchantId).order("created_at", { ascending: false }).limit(300);
  if (storesResult.error) throw new Error("Your merchant stores could not be loaded.");
  const stores = storesResult.data ?? [];
  const storeIds = stores.map((item) => item.id);
  let listings: Record<string, unknown>[] = [];
  if (storeIds.length) {
    const result = await service.from("marketplace_merchant_product_listings")
      .select("id,store_id,product_id,listing_reference,retail_price_minor,currency_code,availability_status,fulfilment_modes,gift_order_supported,listing_status,price_checked_at,availability_checked_at,valid_until,created_at,updated_at")
      .in("store_id", storeIds).order("updated_at", { ascending: false }).limit(1000);
    if (result.error) throw new Error("Your merchant product listings could not be loaded.");
    listings = result.data ?? [];
  }
  const productIds = [...new Set(listings.map((item) => item.product_id as string))];
  let products: Record<string, unknown>[] = [];
  if (productIds.length) {
    const result = await service.from("marketplace_products")
      .select("id,product_name,product_slug,product_status,is_marketplace_eligible,is_gift_eligible")
      .in("id", productIds).limit(1000);
    if (result.error) throw new Error("Your Rewario product references could not be loaded.");
    products = result.data ?? [];
  }
  const cityIds = [...new Set(stores.map((item) => item.city_id as string))];
  let cities: Record<string, unknown>[] = [];
  if (cityIds.length) {
    const result = await service.from("cities").select("id,name,state_id").in("id", cityIds).limit(500);
    if (result.error) throw new Error("Your store locations could not be loaded.");
    cities = result.data ?? [];
  }
  return successResponse({
    merchant, membership, stores, listings, products, cities,
    capabilities: {
      manageTeam: ["merchant_owner", "merchant_admin"].includes(String(membership.member_role)),
      editCatalogue: ["merchant_owner", "merchant_admin", "catalog_manager"].includes(String(membership.member_role)),
      manageStores: ["merchant_owner", "merchant_admin", "store_manager"].includes(String(membership.member_role)),
      submitChanges: true,
      approveOrPublish: false,
      processCollections: ["merchant_owner", "merchant_admin", "store_manager"].includes(String(membership.member_role)),
    },
  }, "Merchant portal workspace loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "merchant-portal-access", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
