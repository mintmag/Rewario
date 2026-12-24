/**
 * Authenticated Rewards redemption request.
 * Points and finite stock are reserved atomically by PostgreSQL.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, requiredString, requiredUuid, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, createdResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "customer-create-reward-redemption", limit: 5, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const body = await parseJsonRequest(request, 2048);
  for (const key of Object.keys(body)) {
    if (!["catalogue_item_id", "idempotency_key"].includes(key)) {
      throw new ValidationError("The Rewards redemption request contains unsupported fields.");
    }
  }
  const catalogueItemId = requiredUuid(body, "catalogue_item_id");
  const idempotencyKey = requiredString(body, "idempotency_key", {
    minLength: 16, maxLength: 128, pattern: /^[A-Za-z0-9._:-]+$/,
  });
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const result = await service.rpc("reserve_reward_redemption_atomic", {
    p_user_id: user.id,
    p_catalogue_item_id: catalogueItemId,
    p_idempotency_key: idempotencyKey,
  });
  if (result.error) {
    const error = result.error as { code?: string; message?: string };
    if (error.code === "P0001") {
      const reason = typeof error.message === "string" ? error.message : "";
      if (/insufficient|limit|account|available|stock|idempotency/i.test(reason)) {
        return conflictResponse("This reward cannot be reserved with the current account, points balance or availability.", { requestId: context.requestId });
      }
    }
    throw new Error("The Rewards redemption could not be reserved.");
  }
  if (!result.data || typeof result.data !== "object") {
    throw new Error("The Rewards redemption reservation response is invalid.");
  }
  const data = result.data as Record<string, unknown>;
  if (data.replayed === true) {
    return successResponse(data, "Your existing Rewards reservation was retrieved.", { requestId: context.requestId });
  }
  return createdResponse(data, "Your points and reward stock have been reserved. Fulfilment has not yet started.", { requestId: context.requestId });
}, { functionName: "customer-create-reward-redemption", allowedMethods: ["POST"] });

Deno.serve(handler);
