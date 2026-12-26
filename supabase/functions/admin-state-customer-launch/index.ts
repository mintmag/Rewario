/**
 * State-wide customer launch administration.
 * Only the global service-launch authority (Super Admin or explicit
 * global delegation) can change readiness or the joint launch state.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import {
  badRequestResponse,
  conflictResponse,
  forbiddenResponse,
  serviceUnavailableResponse,
  successResponse,
} from "../_shared/response.ts";

const LIMIT: RateLimitPolicy = { name: "admin-state-customer-launch", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATES = new Set(["disabled", "enabled", "paused"]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();

  await requireRateLimit({
    policy: LIMIT,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  if (request.method === "GET") {
    const result = await service.rpc("get_state_customer_launch_admin_list", {
      p_actor_user_id: user.id,
    });
    if (result.error) {
      if ((result.error as { code?: string }).code === "42501") {
        return forbiddenResponse("You are not authorised to manage state launch settings.", {
          requestId: context.requestId,
          cacheControl: "no-store",
        });
      }
      throw new Error("State launch settings could not be loaded.");
    }
    return successResponse(result.data, "State launch settings loaded.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  }

  const parsed = await parseJsonRequest(request, 8192);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return badRequestResponse("A valid JSON object is required.", { requestId: context.requestId });
  }
  const body = parsed as Record<string, unknown>;
  const allowed = new Set([
    "state_id", "requested_state", "digital_redemption_ready", "digital_readiness_note",
    "surprises_fulfilment_ready", "surprises_readiness_note", "reason", "expected_version",
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return badRequestResponse("The request contains unsupported fields.", { requestId: context.requestId });
  }

  const key = request.headers.get("idempotency-key")?.trim() ?? "";
  const validNote = (value: unknown) => value === null || (
    typeof value === "string" && value.trim().length <= 2000
  );
  if (
    typeof body.state_id !== "string" || !UUID.test(body.state_id) ||
    typeof body.requested_state !== "string" || !STATES.has(body.requested_state) ||
    typeof body.digital_redemption_ready !== "boolean" ||
    !validNote(body.digital_readiness_note) ||
    typeof body.surprises_fulfilment_ready !== "boolean" ||
    !validNote(body.surprises_readiness_note) ||
    typeof body.reason !== "string" || body.reason.trim().length < 1 || body.reason.trim().length > 1000 ||
    !Number.isSafeInteger(body.expected_version) || (body.expected_version as number) < 0 ||
    !UUID.test(key)
  ) {
    return badRequestResponse(
      "State, joint launch state, both readiness decisions, evidence notes, reason, expected version and a UUID Idempotency-Key are required.",
      { requestId: context.requestId },
    );
  }

  const result = await service.rpc("change_state_customer_launch", {
    p_state_id: body.state_id,
    p_requested_state: body.requested_state,
    p_digital_ready: body.digital_redemption_ready,
    p_digital_note: typeof body.digital_readiness_note === "string" ? body.digital_readiness_note.trim() : null,
    p_surprises_ready: body.surprises_fulfilment_ready,
    p_surprises_note: typeof body.surprises_readiness_note === "string" ? body.surprises_readiness_note.trim() : null,
    p_reason: body.reason.trim(),
    p_expected_version: body.expected_version,
    p_idempotency_key: key,
    p_actor_user_id: user.id,
    p_request_id: context.requestId,
  });

  if (result.error) {
    const code = (result.error as { code?: string }).code;
    if (code === "42501") return forbiddenResponse("You are not authorised to change state launch settings.", { requestId: context.requestId });
    if (code === "40001") return conflictResponse("The state launch setting changed in another session. Refresh and try again.", { requestId: context.requestId });
    if (code === "55000") return conflictResponse("Both readiness approvals, a live eligible merchant listing, a capacity-confirmed statewide delivery zone and an active statewide operating calendar are required before launch.", { requestId: context.requestId });
    if (code === "22023") return badRequestResponse("The state launch request is invalid or its idempotency key has already been used.", { requestId: context.requestId });
    throw new Error("The state launch setting could not be changed.");
  }

  if (!result.data || typeof result.data !== "object") {
    return serviceUnavailableResponse("The state launch change could not be confirmed. Refresh before retrying.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  }
  return successResponse(result.data, "State launch setting confirmed by the server.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-state-customer-launch", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
