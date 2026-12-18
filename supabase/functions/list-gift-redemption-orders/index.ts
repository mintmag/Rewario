/**
 * Public recipient endpoint: retrieve redemption orders for a gift.
 * Access is granted only by a live, redemption-scoped session token.
 * Order details and internal provider/actor fields are never returned.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { parseGiftRedemptionSessionInput } from "../_shared/gift-redemption-orders.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { notFoundResponse, successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "gift-redemption-order-history", limit: 30, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const input = parseGiftRedemptionSessionInput(await parseJsonRequest(request, 2048));
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getRequestIpIdentifier(request),
    store: limiter,
  });

  const giftResult = await service.from("digital_gifts")
    .select("id,status,currency_code,currency_exponent,remaining_value_minor,expires_at")
    .eq("gift_reference", input.giftReference)
    .maybeSingle();
  if (giftResult.error) throw new Error("Redemption history could not be loaded.");
  const gift = giftResult.data;
  if (!gift || !["opened", "partially_redeemed"].includes(gift.status) ||
      (gift.expires_at && new Date(gift.expires_at).getTime() <= Date.now())) {
    return notFoundResponse("The gift or redemption session is unavailable.", { requestId: context.requestId });
  }

  const tokenHash = await sha256Hex(input.accessToken);
  const sessionResult = await service.from("gift_access_sessions")
    .select("id")
    .eq("gift_id", gift.id)
    .eq("access_token_hash", tokenHash)
    .eq("session_scope", "redemption")
    .eq("session_status", "active")
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (sessionResult.error) throw new Error("Redemption authorization could not be checked.");
  if (!sessionResult.data) {
    return notFoundResponse("The gift or redemption session is unavailable.", { requestId: context.requestId });
  }

  const ordersResult = await service.from("gift_redemption_orders")
    .select("id,option_code_snapshot,option_name_snapshot,redemption_type_snapshot,amount_minor,currency_code,status,requested_at,fulfilled_at,failed_at,cancelled_at")
    .eq("gift_id", gift.id)
    .order("created_at", { ascending: false })
    .limit(50);
  if (ordersResult.error) throw new Error("Redemption history could not be loaded.");

  return successResponse({
    gift_reference: input.giftReference,
    remaining_value_minor: String(gift.remaining_value_minor),
    currency_code: gift.currency_code,
    currency_exponent: gift.currency_exponent,
    orders: (ordersResult.data ?? []).map((order) => ({
      order_id: order.id,
      option_code: order.option_code_snapshot,
      option_name: order.option_name_snapshot,
      redemption_type: order.redemption_type_snapshot,
      amount_minor: String(order.amount_minor),
      currency_code: order.currency_code,
      status: order.status,
      requested_at: order.requested_at,
      fulfilled_at: order.fulfilled_at,
      failed_at: order.failed_at,
      cancelled_at: order.cancelled_at,
    })),
  }, "Gift redemption history loaded.", { requestId: context.requestId });
}, { functionName: "list-gift-redemption-orders", allowedMethods: ["POST"] });

Deno.serve(handler);
