import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-merchant-onboarding-create", limit: 10, windowSeconds: 900 };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_marketplace", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });

  const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!UUID_PATTERN.test(key)) return badRequestResponse("A valid Idempotency-Key UUID is required.", { requestId: context.requestId });
  let rawBody: string;
  try { rawBody = await request.text(); } catch { return badRequestResponse("The onboarding request could not be read.", { requestId: context.requestId }); }
  if (new TextEncoder().encode(rawBody).byteLength > 4096) return badRequestResponse("The onboarding request is too large.", { requestId: context.requestId });

  let body: unknown;
  try { body = JSON.parse(rawBody); } catch { return badRequestResponse("A valid JSON request body is required.", { requestId: context.requestId }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequestResponse("The onboarding request is invalid.", { requestId: context.requestId });
  const value = body as Record<string, unknown>;
  const allowed = new Set(["legalBusinessName", "publicDisplayName", "publicWebsiteUrl"]);
  if (Object.keys(value).some((name) => !allowed.has(name))) return badRequestResponse("The onboarding request contains unsupported fields.", { requestId: context.requestId });

  const legal = typeof value.legalBusinessName === "string" ? value.legalBusinessName.trim().replace(/\s+/g, " ") : "";
  const display = typeof value.publicDisplayName === "string" ? value.publicDisplayName.trim().replace(/\s+/g, " ") : "";
  let website: string | null = null;
  if (value.publicWebsiteUrl !== undefined && value.publicWebsiteUrl !== null && value.publicWebsiteUrl !== "") {
    if (typeof value.publicWebsiteUrl !== "string" || value.publicWebsiteUrl.length > 300) return badRequestResponse("The merchant website URL is invalid.", { requestId: context.requestId });
    try { const parsed = new URL(value.publicWebsiteUrl); if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error(); website = parsed.href; }
    catch { return badRequestResponse("Merchant websites must use a valid HTTPS URL.", { requestId: context.requestId }); }
  }
  if (legal.length < 2 || legal.length > 200 || display.length < 2 || display.length > 120 || /[\u0000-\u001f]/.test(legal + display)) {
    return badRequestResponse("Enter a valid legal business name and public display name.", { requestId: context.requestId });
  }

  const normalized = { legalBusinessName: legal, publicDisplayName: display, publicWebsiteUrl: website };
  const bytes = new TextEncoder().encode(JSON.stringify(normalized));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const payloadHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const roleSnapshot = authorization.isSuperAdmin ? "super_admin" : authorization.roles.map((role) => role.roleKey).sort().join(",") || "delegated_marketplace_manager";

  const result = await service.rpc("create_marketplace_merchant_onboarding_atomic", {
    p_admin_user_id: user.id,
    p_admin_role_snapshot: roleSnapshot,
    p_idempotency_key: key,
    p_payload_hash: payloadHash,
    p_legal_business_name: legal,
    p_public_display_name: display,
    p_public_website_url: website,
    p_request_id: context.requestId,
  });
  if (result.error) {
    if (result.error.code === "22023") return badRequestResponse("The onboarding request or idempotency key is invalid. Use a new key for a different merchant.", { requestId: context.requestId });
    throw new Error("The merchant onboarding record could not be created.");
  }
  const record = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!record || typeof record.merchant_id !== "string" || typeof record.verification_case_id !== "string") {
    throw new Error("The onboarding transaction returned an invalid result.");
  }
  return successResponse({
    merchant: { id: record.merchant_id, reference: record.merchant_reference, legalBusinessName: legal, publicDisplayName: display, verificationStatus: "pending", merchantStatus: "pending" },
    verificationCase: { id: record.verification_case_id, reference: record.case_reference, status: "opened" },
    created: record.created === true,
    nextStep: "Collect and review required verification evidence. The merchant is not verified or activated.",
  }, record.created ? "Merchant onboarding case created." : "Existing onboarding request returned safely.", { requestId: context.requestId, cacheControl: "no-store", status: record.created ? 201 : 200 });
}, { functionName: "admin-merchant-onboarding", allowedMethods: ["POST"] });

Deno.serve(handler);
