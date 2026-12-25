import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, forbiddenResponse, notFoundResponse, serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-partner-service-availability", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TARGETS = new Set(["offer","integration"]);
const ACTIONS = new Set(["offer_paused","offer_resumed","integration_disabled","integration_enabled"]);

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,"0")).join("");
}

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const input = await parseJsonRequest(request, 4096);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return badRequestResponse("A valid JSON object is required.", { requestId: context.requestId });
  }
  const body = input as Record<string,unknown>;
  const allowed = new Set(["target_type","target_id","action_code","reason","expected_updated_at"]);
  if (Object.keys(body).some(key => !allowed.has(key))) {
    return badRequestResponse("The request contains unsupported fields.", { requestId: context.requestId });
  }
  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (typeof body.target_type !== "string" || !TARGETS.has(body.target_type)
    || typeof body.target_id !== "string" || !UUID.test(body.target_id)
    || typeof body.action_code !== "string" || !ACTIONS.has(body.action_code)
    || (body.target_type === "offer" && !["offer_paused","offer_resumed"].includes(body.action_code))
    || (body.target_type === "integration" && !["integration_disabled","integration_enabled"].includes(body.action_code))
    || typeof body.reason !== "string" || body.reason.trim().length < 20 || body.reason.trim().length > 1000
    || typeof body.expected_updated_at !== "string" || !Number.isFinite(Date.parse(body.expected_updated_at))
    || !UUID.test(idempotencyKey)) {
    return badRequestResponse("A valid target, action, reason (20–1,000 characters), expected timestamp and UUID Idempotency-Key are required.", { requestId: context.requestId });
  }
  const canonical = JSON.stringify({
    target_type: body.target_type,
    target_id: body.target_id,
    action_code: body.action_code,
    reason: body.reason.trim(),
    expected_updated_at: body.expected_updated_at,
  });
  const result = await service.rpc("admin_partner_service_availability_action_atomic", {
    p_actor_user_id: user.id,
    p_target_type: body.target_type,
    p_target_id: body.target_id,
    p_action_code: body.action_code,
    p_reason: body.reason.trim(),
    p_expected_updated_at: body.expected_updated_at,
    p_idempotency_key: idempotencyKey,
    p_payload_hash: await sha256(canonical),
    p_request_id: context.requestId,
  });
  if (result.error) {
    const code = (result.error as {code?:string}).code;
    if (code === "42501") return forbiddenResponse("You are not authorised to manage partner service availability.", { requestId: context.requestId });
    if (code === "40001") return conflictResponse("This partner service changed in another session. Refresh the directory and try again.", { requestId: context.requestId });
    if (code === "P0002") return notFoundResponse("The selected partner service record could not be found.", { requestId: context.requestId });
    if (code === "22023" || code === "23505") return badRequestResponse("The action is invalid or the idempotency key was reused for a different request.", { requestId: context.requestId });
    if (code === "55000") return conflictResponse(result.error.message || "The partner service is not eligible for this action.", { requestId: context.requestId });
    throw new Error("The partner service availability action could not be completed.");
  }
  if (!result.data || typeof result.data !== "object") {
    return serviceUnavailableResponse("The action could not be confirmed. Refresh the directory before retrying.", { requestId: context.requestId, cacheControl: "no-store" });
  }
  return successResponse(result.data, "Partner service availability updated and audited.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-partner-service-availability", allowedMethods: ["POST"] });

Deno.serve(handler);
