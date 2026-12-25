/**
 * Authenticated, read-only Rewario Rewards balance.
 * The customer identity is always derived from verified Supabase Auth.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { serializeRewardsAccount } from "../_shared/rewards-read.ts";
import { successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "customer-rewards-read", limit: 60, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 1024);
  if (Object.keys(body).length !== 0) {
    throw new ValidationError("The rewards overview request does not accept parameters.");
  }

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const result = await service.from("reward_accounts")
    .select("account_status,points_balance,lifetime_points_earned,lifetime_points_redeemed")
    .eq("user_id", user.id)
    .maybeSingle();

  if (result.error) throw new Error("Your Rewario Rewards account could not be loaded.");
  const account = result.data
    ? serializeRewardsAccount(result.data)
    : {
      account_status: "not_started",
      points_balance: "0",
      lifetime_points_earned: "0",
      lifetime_points_redeemed: "0",
    };

  return successResponse({
    account,
    automatic_point_decay: false,
    redemption_enabled: false,
  }, "Your Rewario Rewards balance was loaded.", { requestId: context.requestId });
}, { functionName: "customer-rewards-overview", allowedMethods: ["POST"] });

Deno.serve(handler);
