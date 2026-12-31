/**
 * Public, customer-safe service availability projection.
 * This endpoint is informational only; transaction entry points must
 * enforce the authoritative state again inside the backend.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "service-launch-status-public", limit: 60, windowSeconds: 300 };

const handler = createEdgeHandler(async (request, context) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: RATE_LIMIT, identifier: getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });
  const result = await service.rpc("get_service_launch_status");

  if (result.error || !result.data || typeof result.data !== "object") {
    return serviceUnavailableResponse(
      "Service availability could not be loaded. Please try again.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  }

  return successResponse(
    result.data,
    "Service availability loaded.",
    { requestId: context.requestId, cacheControl: "no-store" },
  );
}, { functionName: "get-service-launch-status", allowedMethods: ["GET"] });

Deno.serve(handler);
