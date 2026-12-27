import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requireAnyPermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-merchant-governance-read", limit: 50, windowSeconds: 900 };
const FILTERS = new Set(["all", "pending", "under_review", "verified", "rejected", "suspended"]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireAnyPermission(user.id, ["manage_marketplace", "propose_marketplace_verification_decisions", "approve_marketplace_verification_decisions", "manage_marketplace_agreements", "verify_marketplace_agreements", "activate_marketplace_merchants", "terminate_marketplace_agreements", "manage_marketplace_memberships"], service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });

  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const canManageMarketplace = authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace");
  const canPropose = authorization.isSuperAdmin || authorization.permissions.includes("propose_marketplace_verification_decisions");
  const canApprove = authorization.isSuperAdmin || authorization.permissions.includes("approve_marketplace_verification_decisions");
  const canManageAgreements = authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace_agreements");
  const canVerifyAgreements = authorization.isSuperAdmin || authorization.permissions.includes("verify_marketplace_agreements");
  const canActivateMerchants = authorization.isSuperAdmin || authorization.permissions.includes("activate_marketplace_merchants");
  const canTerminateAgreements = authorization.isSuperAdmin || authorization.permissions.includes("terminate_marketplace_agreements");
  const canManageMemberships = authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace_memberships");

  const params = new URL(request.url).searchParams;
  const rawLimit = params.get("limit") ?? "25";
  const rawOffset = params.get("offset") ?? "0";
  const verification = params.get("verification") ?? "all";
  const search = (params.get("q") ?? "").trim();
  const limit = Number(rawLimit), offset = Number(rawOffset);
  if (!/^\d{1,2}$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      !/^\d{1,6}$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000 ||
      !FILTERS.has(verification) || search.length > 80 || /[\u0000-\u001f]/.test(search)) {
    return badRequestResponse("The requested merchant filter or page is invalid.", { requestId: context.requestId });
  }

  let query = service.from("marketplace_merchants")
    .select("id,merchant_reference,legal_business_name,public_display_name,verification_status,verification_level,agreement_status,merchant_status,public_website_url,created_at,updated_at", { count: "exact" })
    .order("updated_at", { ascending: false }).range(offset, offset + limit - 1);
  if (verification !== "all") query = query.eq("verification_status", verification);
  if (search) {
    const safe = search.replace(/[,%()]/g, " ").replace(/\s+/g, " ").trim();
    if (safe) query = query.or("legal_business_name.ilike.%" + safe + "%,public_display_name.ilike.%" + safe + "%,merchant_reference.ilike.%" + safe + "%");
  }
  const merchantResult = await query;
  if (merchantResult.error) throw new Error("The merchant register could not be loaded.");
  const merchants = merchantResult.data ?? [];
  const merchantIds = merchants.map((item) => item.id);
  let activeOwnerMerchantIds = new Set<string>();
  if (canManageMemberships && merchantIds.length) {
    const ownerResult = await service.from("marketplace_merchant_memberships")
      .select("merchant_id").in("merchant_id", merchantIds)
      .eq("member_role", "merchant_owner").eq("membership_status", "active").limit(500);
    if (ownerResult.error) throw new Error("Merchant owner access summaries could not be loaded.");
    activeOwnerMerchantIds = new Set((ownerResult.data ?? []).map((item) => item.merchant_id));
  }
  let stores: Record<string, unknown>[] = [];
  if (merchantIds.length) {
    const result = await service.from("marketplace_merchant_stores")
      .select("id,merchant_id,store_status,created_at").in("merchant_id", merchantIds)
      .order("created_at", { ascending: false }).limit(500);
    if (result.error) throw new Error("Merchant store summaries could not be loaded.");
    stores = result.data ?? [];
  }
  const storeIds = stores.map((item) => item.id as string);
  let listings: Record<string, unknown>[] = [];
  if (storeIds.length) {
    const result = await service.from("marketplace_merchant_product_listings")
      .select("id,store_id,listing_status").in("store_id", storeIds).limit(2000);
    if (result.error) throw new Error("Merchant listing summaries could not be loaded.");
    listings = result.data ?? [];
  }
  const items = merchants.map((merchant) => {
    const merchantStores = stores.filter((item) => item.merchant_id === merchant.id);
    const ids = new Set(merchantStores.map((item) => item.id));
    const merchantListings = listings.filter((item) => ids.has(item.store_id));
    const count = (values: Record<string, unknown>[], key: string, value: string) => values.filter((item) => item[key] === value).length;
    return {
      id: merchant.id, reference: merchant.merchant_reference, legal_name: merchant.legal_business_name,
      display_name: merchant.public_display_name, verification_status: merchant.verification_status, verification_level: merchant.verification_level,
      agreement_status: merchant.agreement_status, merchant_status: merchant.merchant_status,
      website: merchant.public_website_url, owner_active: activeOwnerMerchantIds.has(merchant.id), created_at: merchant.created_at, updated_at: merchant.updated_at,
      stores: { total: merchantStores.length, active: count(merchantStores, "store_status", "active"), pending: count(merchantStores, "store_status", "pending") },
      listings: { total: merchantListings.length, published: count(merchantListings, "listing_status", "published"), under_review: count(merchantListings, "listing_status", "under_review") },
    };
  });
  return successResponse({
    items, page: { limit, offset, total: merchantResult.count ?? 0, has_more: offset + items.length < (merchantResult.count ?? 0) },
    filters: { verification, search },
    capabilities: { onboarding: canManageMarketplace, verification_access: canManageMarketplace || canPropose || canApprove, evidence_upload_and_review: canManageMarketplace, decision_proposal: canPropose, decision_checker: canApprove, agreement_access: canManageAgreements || canVerifyAgreements || canActivateMerchants || canTerminateAgreements, agreement_management: canManageAgreements, agreement_verification: canVerifyAgreements, merchant_activation: canActivateMerchants, agreement_termination: canTerminateAgreements, membership_management: canManageMemberships, store_mutations: false, listing_decisions: false },
  }, "Merchant governance register loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-merchant-governance", allowedMethods: ["GET"] });

Deno.serve(handler);
