/**
 * Public recipient endpoint: list enabled redemption options for a
 * gift using its short-lived redemption-scoped access token.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { parseGiftRedemptionSessionInput } from "../_shared/gift-redemption-orders.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { notFoundResponse, successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "gift-redemption-options", limit: 30, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const input = parseGiftRedemptionSessionInput(await parseJsonRequest(request, 2048));
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({ policy: RATE_LIMIT, identifier: getRequestIpIdentifier(request), store: limiter });

  const giftResult = await service.from("digital_gifts")
    .select("id,status,currency_code,currency_exponent,remaining_value_minor,expires_at")
    .eq("gift_reference", input.giftReference)
    .maybeSingle();
  if (giftResult.error) throw new Error("Gift redemption options could not be loaded.");
  const gift = giftResult.data;
  if (!gift || !["opened","partially_redeemed"].includes(gift.status) || BigInt(String(gift.remaining_value_minor)) <= 0n ||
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

  const compositionResult = await service.from("digital_gift_compositions")
    .select("route")
    .eq("gift_id", gift.id)
    .maybeSingle();
  if (compositionResult.error) throw new Error("Gift redemption route could not be checked.");
  const isRewarioCreditsGift = compositionResult.data?.route === "rewario_credits";

  const optionsResult = await service.from("gift_redemption_options")
    .select("id,option_code,display_name,description,redemption_type,country_code,currency_code,minimum_amount_minor,maximum_amount_minor,requires_phone,requires_network,requires_offer,details_schema,display_order")
    .eq("is_enabled", true)
    .eq("country_code", "NG")
    .eq("currency_code", gift.currency_code)
    .order("display_order", { ascending: true });
  if (optionsResult.error) throw new Error("Redemption options could not be loaded.");

  const touchResult = await service.from("gift_access_sessions")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", sessionResult.data.id);
  if (touchResult.error) throw new Error("Redemption session could not be refreshed.");

  return successResponse({
    gift_reference: input.giftReference,
    remaining_value_minor: String(gift.remaining_value_minor),
    currency_code: gift.currency_code,
    currency_exponent: gift.currency_exponent,
    options: (optionsResult.data ?? []).filter(option => option.option_code !== "merchant_voucher_ng" || isRewarioCreditsGift),
  }, "Available gift redemption options loaded.", { requestId: context.requestId });
}, { functionName: "list-gift-redemption-options", allowedMethods: ["POST"] });

Deno.serve(handler);
