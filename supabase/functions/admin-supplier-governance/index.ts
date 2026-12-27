import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requireAnyPermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-supplier-governance-read", limit: 50, windowSeconds: 900 };
const FILTERS = new Set(["all", "pending", "under_review", "verified", "rejected", "suspended"]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireAnyPermission(user.id, ["manage_suppliers", "review_suppliers"], service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const canOnboard = authorization.isSuperAdmin || authorization.permissions.includes("manage_suppliers");
  const canReview = authorization.isSuperAdmin || authorization.permissions.includes("review_suppliers");

  const params = new URL(request.url).searchParams;
  const rawLimit = params.get("limit") ?? "25", rawOffset = params.get("offset") ?? "0";
  const verification = params.get("verification") ?? "all", search = (params.get("q") ?? "").trim();
  const limit = Number(rawLimit), offset = Number(rawOffset);
  if (!/^\d{1,2}$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      !/^\d{1,6}$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000 ||
      !FILTERS.has(verification) || search.length > 80 || /[\u0000-\u001f]/.test(search)) {
    return badRequestResponse("The requested supplier filter or page is invalid.", { requestId: context.requestId });
  }

  let query = service.from("suppliers")
    .select("id,supplier_reference,legal_business_name,trading_name,business_type,country_code,verification_status,verification_level,supplier_status,agreement_status,created_at,updated_at", { count: "exact" })
    .order("updated_at", { ascending: false }).range(offset, offset + limit - 1);
  if (verification !== "all") query = query.eq("verification_status", verification);
  if (search) {
    const safe = search.replace(/[,%()]/g, " ").replace(/\s+/g, " ").trim();
    if (safe) query = query.or("legal_business_name.ilike.%" + safe + "%,trading_name.ilike.%" + safe + "%,supplier_reference.ilike.%" + safe + "%");
  }
  const result = await query;
  if (result.error) throw new Error("The supplier governance register could not be loaded.");
  const suppliers = result.data ?? [];
  const supplierIds = suppliers.map((item) => item.id);
  let cases: Record<string, unknown>[] = [];
  if (supplierIds.length) {
    const caseResult = await service.from("supplier_verification_cases")
      .select("id,supplier_id,case_reference,case_status,opened_at,updated_at")
      .in("supplier_id", supplierIds).order("opened_at", { ascending: false }).limit(500);
    if (caseResult.error) throw new Error("Supplier verification case summaries could not be loaded.");
    cases = caseResult.data ?? [];
  }
  const items = suppliers.map((supplier) => {
    const supplierCases = cases.filter((item) => item.supplier_id === supplier.id);
    const activeCase = supplierCases.find((item) => ["opened", "submitted", "under_review"].includes(String(item.case_status))) ?? supplierCases[0] ?? null;
    return {
      id: supplier.id, reference: supplier.supplier_reference, legal_name: supplier.legal_business_name,
      trading_name: supplier.trading_name, business_type: supplier.business_type, country_code: supplier.country_code,
      verification_status: supplier.verification_status, verification_level: supplier.verification_level, supplier_status: supplier.supplier_status,
      agreement_status: supplier.agreement_status, created_at: supplier.created_at, updated_at: supplier.updated_at,
      verification_case: activeCase ? { id: activeCase.id, reference: activeCase.case_reference, status: activeCase.case_status, opened_at: activeCase.opened_at } : null,
    };
  });
  return successResponse({
    items, page: { limit, offset, total: result.count ?? items.length, has_more: offset + items.length < (result.count ?? items.length) },
    capabilities: { onboarding: canOnboard, verification_access: canReview || canOnboard },
  }, "Supplier governance register loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-supplier-governance", allowedMethods: ["GET"] });

Deno.serve(handler);
