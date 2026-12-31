/**
 * Public recipient endpoint: reserve gift value for an enabled
 * redemption option. No ledger debit occurs until trusted fulfilment.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { parseGiftRedemptionOrderInput } from "../_shared/gift-redemption-orders.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, createdResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const IP_RATE_LIMIT: RateLimitPolicy = { name: "gift-redemption-order-ip", limit: 30, windowSeconds: 900 };
const GIFT_RATE_LIMIT: RateLimitPolicy = { name: "gift-redemption-order-gift", limit: 10, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const input = parseGiftRedemptionOrderInput(await parseJsonRequest(request, 4096));
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  const ip = getRequestIpIdentifier(request);
  await requireRateLimit({ policy: IP_RATE_LIMIT, identifier: ip, store: limiter });
  await requireRateLimit({ policy: GIFT_RATE_LIMIT, identifier: ip + ":gift:" + input.giftReference, store: limiter });

  const giftResult = await service.from("digital_gifts")
    .select("id,status,currency_code,expires_at")
    .eq("gift_reference", input.giftReference)
    .maybeSingle();
  if (giftResult.error) throw new Error("Gift redemption could not be processed.");
  if (!giftResult.data) return notFoundResponse("The gift or redemption session is unavailable.", { requestId: context.requestId });

  const optionResult = await service.from("gift_redemption_options")
    .select("id,option_code,redemption_type,requires_phone,requires_network,requires_offer,currency_code,is_enabled")
    .eq("option_code", input.optionCode)
    .eq("is_enabled", true)
    .maybeSingle();
  if (optionResult.error) throw new Error("The redemption option could not be checked.");
  if (!optionResult.data || optionResult.data.currency_code !== giftResult.data.currency_code) {
    return conflictResponse("That redemption option is not currently available for this gift.", { requestId: context.requestId });
  }

  const option = optionResult.data;
  if (option.option_code === "merchant_voucher_ng") {
    return conflictResponse("Choose an eligible merchant product and store. Merchant Credits redemptions must use the verified listing checkout.", { requestId: context.requestId });
  }
  if ((option.requires_phone && !input.details.phone_number) ||
      (option.requires_network && !input.details.network) ||
      (option.requires_offer && !input.details.offer_reference)) {
    throw new ValidationError("Complete all details required by the selected redemption option.");
  }
  if ((!option.requires_phone && input.details.phone_number) ||
      (!option.requires_network && input.details.network) ||
      (!option.requires_offer && input.details.offer_reference)) {
    throw new ValidationError("Remove details that are not required by the selected redemption option.");
  }

  const tokenHash = await sha256Hex(input.accessToken);
  const result = await service.rpc("reserve_gift_redemption_order", {
    p_gift_id: giftResult.data.id,
    p_access_token_hash: tokenHash,
    p_option_id: option.id,
    p_amount_minor: input.amountMinor,
    p_details: input.details,
    p_idempotency_key: input.idempotencyKey,
    p_recipient_user_id: null,
  });

  if (result.error) {
    const rpcError = result.error as { code?: string; message?: string };
    if (rpcError.code === "P0001") {
      const reason = typeof rpcError.message === "string" ? rpcError.message : "";
      if (/session/i.test(reason)) {
        return conflictResponse("Your redemption authorization has expired. Verify the separate redemption secret again.", { requestId: context.requestId });
      }
      if (/amount|balance/i.test(reason)) {
        return conflictResponse("The requested amount exceeds the currently available gift value.", { requestId: context.requestId });
      }
      if (/option/i.test(reason)) {
        return conflictResponse("The selected redemption option is no longer available.", { requestId: context.requestId });
      }
      if (/idempotency/i.test(reason)) {
        return conflictResponse("This request identifier was already used with different order details.", { requestId: context.requestId });
      }
      return conflictResponse("The gift or redemption request is no longer available.", { requestId: context.requestId });
    }
    throw new Error("The redemption reservation could not be recorded.");
  }
  if (!result.data) throw new Error("The redemption reservation could not be recorded.");

  const data = result.data as Record<string, unknown>;
  const message = "Your redemption request is reserved. Gift value will be debited only after fulfilment is confirmed.";
  return data.replayed === true
    ? successResponse(data, message, { requestId: context.requestId })
    : createdResponse(data, message, { requestId: context.requestId });
}, { functionName: "create-gift-redemption-order", allowedMethods: ["POST"] });

Deno.serve(handler);
