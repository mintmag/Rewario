/**
 * Authenticated, paginated Rewario Rewards activity.
 * Only the verified user's own reward account and ledger are queried.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { parseRewardsHistoryPage, serializeRewardsLedgerEntry } from "../_shared/rewards-read.ts";
import { successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "customer-rewards-read", limit: 60, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const page = parseRewardsHistoryPage(await parseJsonRequest(request, 1024));

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const accountResult = await service.from("reward_accounts")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (accountResult.error) throw new Error("Your Rewario Rewards account could not be loaded.");
  if (!accountResult.data?.id) {
    return successResponse({
      activity: [],
      pagination: { limit: page.limit, offset: page.offset, has_more: false, next_offset: null },
    }, "Your Rewario Rewards activity was loaded.", { requestId: context.requestId });
  }

  const result = await service.from("reward_points_ledger")
    .select("id,entry_type,direction,points,balance_after,created_at")
    .eq("reward_account_id", accountResult.data.id)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(page.offset, page.offset + page.limit);

  if (result.error || !Array.isArray(result.data)) {
    throw new Error("Your Rewario Rewards activity could not be loaded.");
  }

  const hasMore = result.data.length > page.limit;
  const activity = result.data.slice(0, page.limit).map(serializeRewardsLedgerEntry);

  return successResponse({
    activity,
    pagination: {
      limit: page.limit,
      offset: page.offset,
      has_more: hasMore,
      next_offset: hasMore ? page.offset + page.limit : null,
    },
  }, "Your Rewario Rewards activity was loaded.", { requestId: context.requestId });
}, { functionName: "customer-rewards-activity", allowedMethods: ["POST"] });

Deno.serve(handler);
