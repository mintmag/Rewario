/**
 * Authenticated, read-only Rewards catalogue and informational eligibility.
 * This endpoint never reserves or spends points.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { buildRewardsCatalogueEligibility, serializeRewardsCatalogueItem } from "../_shared/rewards-catalogue.ts";
import { successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "customer-rewards-catalogue", limit: 30, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 1024);
  if (Object.keys(body).length !== 0) throw new ValidationError("The Rewards catalogue request does not accept parameters.");

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const [accountResult, catalogueResult] = await Promise.all([
    service.from("reward_accounts")
      .select("account_status,points_balance")
      .eq("user_id", user.id)
      .maybeSingle(),
    service.from("reward_catalogue_items")
      .select("id,item_code,item_name,description,item_type,points_cost,available_quantity,country_code,starts_at,ends_at")
      .eq("item_status", "active")
      .or("country_code.is.null,country_code.eq.NG")
      .order("points_cost", { ascending: true })
      .limit(100),
  ]);

  if (accountResult.error || catalogueResult.error) {
    throw new Error("The Rewario Rewards catalogue could not be loaded.");
  }
  const account = accountResult.data
    ? { account_status: accountResult.data.account_status, points_balance: accountResult.data.points_balance }
    : { account_status: "not_started", points_balance: "0" };
  const now = Date.now();
  const items = (catalogueResult.data ?? []).map((row) => {
    const item = serializeRewardsCatalogueItem(row, now);
    return { ...item, eligibility: buildRewardsCatalogueEligibility(account, item) };
  });

  return successResponse({
    items,
    account: {
      account_status: account.account_status,
      points_balance: String(account.points_balance),
    },
    redemption_enabled: false,
    catalogue_limit: 100,
  }, "The Rewario Rewards catalogue was loaded. Redemption is not yet enabled.", { requestId: context.requestId });
}, { functionName: "customer-rewards-catalogue", allowedMethods: ["POST"] });

Deno.serve(handler);
