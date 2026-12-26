import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-supplier-onboarding-create", limit: 10, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BUSINESS_TYPES = new Set(["manufacturer", "distributor", "wholesaler", "retailer", "brand_owner", "individual_vendor", "other"]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_suppliers", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });

  const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!UUID.test(key)) return badRequestResponse("A valid Idempotency-Key UUID is required.", { requestId: context.requestId });
  let raw: string;
  try { raw = await request.text(); } catch { return badRequestResponse("The supplier onboarding request could not be read.", { requestId: context.requestId }); }
  if (new TextEncoder().encode(raw).byteLength > 4096) return badRequestResponse("The supplier onboarding request is too large.", { requestId: context.requestId });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return badRequestResponse("A valid JSON request body is required.", { requestId: context.requestId }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequestResponse("The supplier onboarding request is invalid.", { requestId: context.requestId });
  const value = body as Record<string, unknown>;
  const allowed = new Set(["legalBusinessName", "tradingName", "businessType", "countryCode", "businessEmail", "businessPhone", "websiteUrl", "businessAddress"]);
  if (Object.keys(value).some((name) => !allowed.has(name))) return badRequestResponse("The supplier onboarding request contains unsupported fields.", { requestId: context.requestId });

  const clean = (item: unknown, min: number, max: number): string | null => {
    if (typeof item !== "string") return null;
    const result = item.trim().replace(/\s+/g, " ");
    return result.length >= min && result.length <= max && !/[\u0000-\u001f\u007f]/.test(result) ? result : null;
  };
  const legal = clean(value.legalBusinessName, 2, 200);
  const hasTrading = value.tradingName !== undefined && value.tradingName !== null && value.tradingName !== "";
  const trading = hasTrading ? clean(value.tradingName, 2, 200) : null;
  const businessType = typeof value.businessType === "string" ? value.businessType : "";
  const countryCode = typeof value.countryCode === "string" ? value.countryCode.trim().toUpperCase() : "";
  const email = typeof value.businessEmail === "string" ? value.businessEmail.trim().toLowerCase() : "";
  const hasPhone = value.businessPhone !== undefined && value.businessPhone !== null && value.businessPhone !== "";
  const hasAddress = value.businessAddress !== undefined && value.businessAddress !== null && value.businessAddress !== "";
  const phone = hasPhone ? clean(value.businessPhone, 7, 30) : null;
  const address = hasAddress ? clean(value.businessAddress, 4, 500) : null;
  let website: string | null = null;
  if (value.websiteUrl !== undefined && value.websiteUrl !== null && value.websiteUrl !== "") {
    if (typeof value.websiteUrl !== "string" || value.websiteUrl.length > 2048) return badRequestResponse("The supplier website URL is invalid.", { requestId: context.requestId });
    try {
      const parsed = new URL(value.websiteUrl);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname) throw new Error();
      website = parsed.href;
    } catch { return badRequestResponse("Supplier websites must use a valid HTTPS URL.", { requestId: context.requestId }); }
  }
  if (!legal || (hasTrading && !trading) || !BUSINESS_TYPES.has(businessType) ||
    !/^[A-Z]{2}$/.test(countryCode) || (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) || (!email && !phone) ||
    (hasPhone && !phone) || (hasAddress && !address)) {
    return badRequestResponse("Enter valid supplier identity, business type, country and at least one reachable email or phone contact.", { requestId: context.requestId });
  }

  const normalized = { legalBusinessName: legal, tradingName: trading, businessType, countryCode, businessEmail: email || null, businessPhone: phone, websiteUrl: website, businessAddress: address };
  const bytes = new TextEncoder().encode(JSON.stringify(normalized));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const payloadHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const roleSnapshot = authorization.isSuperAdmin ? "super_admin" : authorization.roles.map((role) => role.roleKey).sort().join(",") || "delegated_supplier_manager";

  const result = await service.rpc("create_supplier_onboarding_atomic", {
    p_admin_user_id: user.id,
    p_admin_role_snapshot: roleSnapshot,
    p_idempotency_key: key,
    p_payload_hash: payloadHash,
    p_legal_business_name: legal,
    p_trading_name: trading,
    p_business_type: businessType,
    p_country_code: countryCode,
    p_business_email: email || null,
    p_business_phone: phone,
    p_website_url: website,
    p_business_address: address,
    p_request_id: context.requestId,
  });
  if (result.error) {
    if (result.error.code === "22023") return badRequestResponse("Supplier details, country or idempotency key are invalid.", { requestId: context.requestId });
    if (result.error.code === "23505") return conflictResponse("A supplier with this reference or request already exists. Refresh the register.", { requestId: context.requestId });
    throw new Error("The supplier onboarding record could not be created.");
  }
  const record = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!record || typeof record.supplier_id !== "string" || typeof record.verification_case_id !== "string") {
    throw new Error("Supplier onboarding returned an invalid result.");
  }
  return successResponse({
    supplier: { id: record.supplier_id, reference: record.supplier_reference, legalBusinessName: legal, tradingName: trading, businessType, countryCode, verificationStatus: "pending", supplierStatus: record.supplier_status, agreementStatus: "not_signed" },
    verificationCase: { id: record.verification_case_id, reference: record.case_reference, status: "opened" },
    created: record.created === true,
    nextStep: "Complete supplier due diligence, private evidence review and a separate signed agreement before any supplier access or activation.",
  }, record.created ? "Pending supplier onboarding case created." : "Existing supplier onboarding request returned safely.", {
    requestId: context.requestId, cacheControl: "no-store", status: record.created ? 201 : 200,
  });
}, { functionName: "admin-supplier-onboarding", allowedMethods: ["POST"] });

Deno.serve(handler);
