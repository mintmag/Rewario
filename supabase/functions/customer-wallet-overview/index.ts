/**
 * Authenticated, read-only Rewario Credit account overview.
 * The account owner is derived only from verified Supabase Auth.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { serializeWalletAccount } from "../_shared/wallet-read.ts";
import { successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "customer-wallet-read", limit: 60, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 1024);
  if (Object.keys(body).length !== 0) {
    throw new ValidationError("The wallet overview request does not accept parameters.");
  }

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const result = await service.from("credit_accounts")
    .select("account_type,status,currency_code,available_balance_minor")
    .eq("user_id", user.id)
    .eq("account_type", "general")
    .eq("currency_code", "NGN")
    .maybeSingle();

  if (result.error || !result.data) {
    throw new Error("Your Rewario Credit account could not be loaded.");
  }

  return successResponse({
    account: serializeWalletAccount(result.data),
    top_up_enabled: false,
  }, "Your Rewario Credit account was loaded.", { requestId: context.requestId });
}, { functionName: "customer-wallet-overview", allowedMethods: ["POST"] });

Deno.serve(handler);
