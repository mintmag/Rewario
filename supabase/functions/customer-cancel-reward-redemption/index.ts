/**
 * Authenticated cancellation of an unfulfilled Rewards reservation.
 * PostgreSQL restores points and reserved stock in one idempotent transaction.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, requiredUuid, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "customer-cancel-reward-redemption", limit: 5, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const body = await parseJsonRequest(request, 1024);
  for (const key of Object.keys(body)) {
    if (key !== "redemption_id") {
      throw new ValidationError("The Rewards cancellation request contains unsupported fields.");
    }
  }
  const redemptionId = requiredUuid(body, "redemption_id");
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const result = await service.rpc("cancel_reward_redemption_atomic", {
    p_user_id: user.id,
    p_redemption_id: redemptionId,
  });
  if (result.error) {
    const error = result.error as { code?: string; message?: string };
    if (error.code === "P0001") {
      return conflictResponse("This Rewards reservation cannot be cancelled in its current state.", { requestId: context.requestId });
    }
    throw new Error("The Rewards cancellation could not be processed.");
  }
  if (!result.data || typeof result.data !== "object") {
    throw new Error("The Rewards cancellation response is invalid.");
  }
  return successResponse(result.data, "Your Rewards reservation has been cancelled and its points have been restored.", { requestId: context.requestId });
}, { functionName: "customer-cancel-reward-redemption", allowedMethods: ["POST"] });

Deno.serve(handler);
