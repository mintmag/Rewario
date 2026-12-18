/**
 * Rewario administrative gift-redemption operations.
 * Requires a verified Supabase user and manage_gift_redemptions
 * permission in the Nigeria country scope.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseAdminGiftRedemptionAction } from "../_shared/admin-gift-redemption.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { conflictResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const ADMIN_RATE_LIMIT: RateLimitPolicy = { name: "admin-gift-redemption-actions", limit: 60, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const input = parseAdminGiftRedemptionAction(await parseJsonRequest(request, 4096));
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();

  await requirePermission(
    user.id,
    "manage_gift_redemptions",
    service,
    { scopeType: "country", scopeId: "NG" },
  );

  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({
    policy: ADMIN_RATE_LIMIT,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: limiter,
  });

  if (input.action === "list") {
    let query = service.from("gift_redemption_orders")
      .select("id,gift_id,country_code,option_code_snapshot,option_name_snapshot,redemption_type_snapshot,amount_minor,currency_code,details,status,ledger_entry_id,provider_reference,failure_reason,requested_at,fulfilled_at,failed_at,cancelled_at,fulfilled_by,released_by,created_at,updated_at")
      .eq("country_code", "NG")
      .order("created_at", { ascending: false })
      .range(input.offset, input.offset + input.limit);

    if (input.status !== "all") query = query.eq("status", input.status);

    const ordersResult = await query;
    if (ordersResult.error) throw new Error("Redemption orders could not be loaded.");
    const rows = ordersResult.data ?? [];
    const hasMore = rows.length > input.limit;
    const page = rows.slice(0, input.limit);
    const giftIds = [...new Set(page.map((row) => row.gift_id).filter((id): id is string => typeof id === "string"))];
    const giftRefs = new Map<string,string>();

    if (giftIds.length > 0) {
      const giftsResult = await service.from("digital_gifts")
        .select("id,gift_reference")
        .in("id", giftIds);
      if (giftsResult.error) throw new Error("Gift references could not be loaded.");
      for (const gift of giftsResult.data ?? []) giftRefs.set(gift.id, gift.gift_reference);
    }

    const orders = page.map((row) => {
      const { gift_id, ...safeOrder } = row;
      return {
        ...safeOrder,
        gift_reference: giftRefs.get(gift_id) ?? null,
      };
    });

    return successResponse({
      orders,
      has_more: hasMore,
      next_offset: hasMore ? input.offset + input.limit : null,
    }, "Gift redemption orders loaded.", { requestId: context.requestId });
  }

  const orderResult = await service.from("gift_redemption_orders")
    .select("id,country_code,status")
    .eq("id", input.orderId)
    .maybeSingle();
  if (orderResult.error) throw new Error("The redemption order could not be checked.");
  if (!orderResult.data) return notFoundResponse("Redemption order not found.", { requestId: context.requestId });
  if (orderResult.data.country_code !== "NG") {
    return notFoundResponse("Redemption order not found in your authorised country scope.", { requestId: context.requestId });
  }
  if (!["pending","processing"].includes(orderResult.data.status)) {
    return conflictResponse("This redemption order is no longer awaiting fulfilment.", { requestId: context.requestId });
  }

  let result;
  if (input.action === "fulfill") {
    result = await service.rpc("fulfill_gift_redemption_order", {
      p_order_id: input.orderId,
      p_provider_reference: input.providerReference,
      p_actor_user_id: user.id,
    });
  } else {
    result = await service.rpc("release_gift_redemption_order", {
      p_order_id: input.orderId,
      p_target_status: input.action === "fail" ? "failed" : "cancelled",
      p_reason: input.reason,
      p_actor_user_id: user.id,
    });
  }

  if (result.error) {
    const rpcError = result.error as { code?: string };
    if (rpcError.code === "P0001") {
      return conflictResponse("The redemption order changed or could not be processed. Refresh the queue and try again.", { requestId: context.requestId });
    }
    throw new Error("The redemption order action could not be completed.");
  }

  return successResponse(result.data, "Redemption order " + (input.action === "fulfill" ? "fulfilled." : input.action === "fail" ? "failed and value released." : "cancelled and value released."), { requestId: context.requestId });
}, { functionName: "admin-gift-redemption-orders", allowedMethods: ["POST"] });

Deno.serve(handler);
