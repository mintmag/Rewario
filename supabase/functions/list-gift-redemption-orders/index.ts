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
import { toRecipientRedemptionOrder } from "../_shared/gift-redemption-history.ts";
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
  if (!gift) {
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
  const redemptionIds = (ordersResult.data ?? []).map(order => order.id);
  const merchantOrdersResult = redemptionIds.length
    ? await service.from("merchant_gift_credit_redemption_orders")
        .select("id,gift_redemption_order_id,product_name_snapshot,store_name_snapshot,store_address_snapshot,status,ready_for_collection_at,collected_at")
        .in("gift_redemption_order_id", redemptionIds)
    : { data: [], error: null };
  if (merchantOrdersResult.error) throw new Error("Merchant redemption status could not be loaded.");
  const merchantOrderMap = new Map((merchantOrdersResult.data ?? []).map(order => [order.gift_redemption_order_id, order]));

  return successResponse({
    gift_reference: input.giftReference,
    remaining_value_minor: String(gift.remaining_value_minor),
    currency_code: gift.currency_code,
    currency_exponent: gift.currency_exponent,
    orders: (ordersResult.data ?? []).map((order) => {
      const merchantOrder = merchantOrderMap.get(order.id);
      return {
        ...toRecipientRedemptionOrder(order as Record<string, unknown>),
        ...(merchantOrder ? {
          merchant_order_id: merchantOrder.id,
          merchant_status: merchantOrder.status,
          product_name: merchantOrder.product_name_snapshot,
          store_name: merchantOrder.store_name_snapshot,
          store_address: merchantOrder.store_address_snapshot,
          ready_for_collection_at: merchantOrder.ready_for_collection_at,
          collected_at: merchantOrder.collected_at,
        } : {}),
      };
    }),
  }, "Gift redemption history loaded.", { requestId: context.requestId });
}, { functionName: "list-gift-redemption-orders", allowedMethods: ["POST"] });

Deno.serve(handler);
