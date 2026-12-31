/**
 * Authenticated, paginated Rewario Credit ledger history.
 * Only the verified user's general NGN credit account is queried.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { parseWalletHistoryPage, serializeWalletLedgerEntry } from "../_shared/wallet-read.ts";
import { successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "customer-wallet-read", limit: 60, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const page = parseWalletHistoryPage(await parseJsonRequest(request, 1024));

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const accountResult = await service.from("credit_accounts")
    .select("id")
    .eq("user_id", user.id)
    .eq("account_type", "general")
    .eq("currency_code", "NGN")
    .maybeSingle();

  if (accountResult.error || !accountResult.data?.id) {
    throw new Error("Your Rewario Credit account could not be loaded.");
  }

  const result = await service.from("credit_ledger_entries")
    .select("id,entry_type,direction,amount_minor,balance_after_minor,currency_code,created_at")
    .eq("account_id", accountResult.data.id)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(page.offset, page.offset + page.limit);

  if (result.error || !Array.isArray(result.data)) {
    throw new Error("Your Rewario Credit activity could not be loaded.");
  }

  const hasMore = result.data.length > page.limit;
  const transactions = result.data.slice(0, page.limit).map(serializeWalletLedgerEntry);

  return successResponse({
    transactions,
    pagination: {
      limit: page.limit,
      offset: page.offset,
      has_more: hasMore,
      next_offset: hasMore ? page.offset + page.limit : null,
    },
  }, "Your Rewario Credit activity was loaded.", { requestId: context.requestId });
}, { functionName: "customer-wallet-transactions", allowedMethods: ["POST"] });

Deno.serve(handler);
