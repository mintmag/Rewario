/**
 * Rewario super-admin / explicitly delegated service launch controls.
 * Identity is verified through Supabase Auth. The database rechecks
 * global launch permission, version, idempotency and audit atomically.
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

const ADMIN_LIMIT: RateLimitPolicy = {
  name: "admin-service-launch",
  limit: 30,
  windowSeconds: 900,
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SERVICES = new Set(["digital_gift_cards", "rewario_surprises"]);
const STATES = new Set(["disabled", "coming_soon", "enabled", "paused"]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);

  await requireRateLimit({
    policy: ADMIN_LIMIT,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: limiter,
  });

  if (request.method === "GET") {
    const result = await service.rpc("get_service_launch_admin_state", {
      p_actor_user_id: user.id,
    });

    if (result.error) {
      const code = (result.error as { code?: string }).code;
      if (code === "42501") {
        return forbiddenResponse("You are not authorised to manage service launch settings.", {
          requestId: context.requestId,
          cacheControl: "no-store",
        });
      }
      throw new Error("Service launch settings could not be loaded.");
    }

    return successResponse(result.data, "Service launch settings loaded.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  }

  const input = await parseJsonRequest(request, 4096);
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    return badRequestResponse("A valid JSON object is required.", { requestId: context.requestId });
  }

  const body = input as Record<string, unknown>;
  const allowedKeys = new Set(["service_code", "requested_state", "reason", "expected_version"]);
  if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
    return badRequestResponse("The request contains unsupported fields.", { requestId: context.requestId });
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (
    typeof body.service_code !== "string" ||
    !SERVICES.has(body.service_code) ||
    typeof body.requested_state !== "string" ||
    !STATES.has(body.requested_state) ||
    typeof body.reason !== "string" ||
    body.reason.trim().length < 1 ||
    body.reason.trim().length > 1000 ||
    !Number.isSafeInteger(body.expected_version) ||
    (body.expected_version as number) < 1 ||
    !UUID_PATTERN.test(idempotencyKey)
  ) {
    return badRequestResponse(
      "Service, state, reason, expected version and a UUID Idempotency-Key are required.",
      { requestId: context.requestId },
    );
  }

  const result = await service.rpc("change_service_launch_state", {
    p_service_code: body.service_code,
    p_requested_state: body.requested_state,
    p_reason: body.reason.trim(),
    p_expected_version: body.expected_version,
    p_idempotency_key: idempotencyKey,
    p_actor_user_id: user.id,
    p_request_id: context.requestId,
  });

  if (result.error) {
    const code = (result.error as { code?: string }).code;
    if (code === "42501") {
      return forbiddenResponse("You are not authorised to change service launch settings.", {
        requestId: context.requestId,
      });
    }
    if (code === "40001") {
      return conflictResponse("The service setting changed in another session. Refresh and try again.", {
        requestId: context.requestId,
      });
    }
    if (code === "55000") {
      return conflictResponse("This service cannot be enabled until its transaction and fulfilment entry points pass the server-side readiness checks.", {
        requestId: context.requestId,
      });
    }
    if (code === "22023") {
      return badRequestResponse("The request is invalid or its idempotency key was used for a different request.", {
        requestId: context.requestId,
      });
    }
    throw new Error("The service launch setting could not be changed.");
  }

  if (!result.data || typeof result.data !== "object") {
    return serviceUnavailableResponse("The change could not be confirmed. Refresh the settings before retrying.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  }

  return successResponse(result.data, "Service launch setting confirmed by the server.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-service-launch", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
