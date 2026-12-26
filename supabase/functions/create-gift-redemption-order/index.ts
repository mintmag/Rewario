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
import { conflictResponse, createdResponse, errorResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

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
    .select("id,status,currency_code,expires_at,gift_choice_mode,selected_redemption_snapshot")
    .eq("gift_reference", input.giftReference)
    .maybeSingle();
  if (giftResult.error) throw new Error("Gift redemption could not be processed.");
  if (!giftResult.data) return notFoundResponse("The gift or redemption session is unavailable.", { requestId: context.requestId });

  const optionResult = await service.from("gift_redemption_options")
    .select("id,option_code,redemption_type,requires_phone,requires_network,requires_offer,currency_code,is_enabled,details_schema")
    .eq("option_code", input.optionCode)
    .eq("is_enabled", true)
    .maybeSingle();
  if (optionResult.error) throw new Error("The redemption option could not be checked.");
  if (!optionResult.data || optionResult.data.currency_code !== giftResult.data.currency_code) {
    return conflictResponse("That redemption option is not currently available for this gift.", { requestId: context.requestId });
  }

  const option = optionResult.data;
  const gift = giftResult.data as any;
  const snapshot = (gift.selected_redemption_snapshot ?? {}) as Record<string, any>;
  if (gift.gift_choice_mode === "restricted" && snapshot.option_code !== option.option_code) {
    return conflictResponse("This gift is restricted to the selection made by the sender.", { requestId: context.requestId });
  }
  if (option.option_code === "merchant_voucher_ng") {
    const listingId = input.details.offer_reference;
    const listingResult = await service.from("marketplace_merchant_product_listings")
      .select("id,product_id,variant_id,retail_price_minor,currency_code,valid_until,product:marketplace_products!inner(product_name,product_status,is_gift_eligible),store:marketplace_merchant_stores!inner(id,store_name,store_status,merchant:marketplace_merchants!inner(id,public_display_name,merchant_status,verification_status,agreement_status))")
      .eq("id", listingId).eq("listing_status", "published").eq("availability_status", "available")
      .eq("gift_order_supported", true).gt("retail_price_minor", 0).eq("currency_code", gift.currency_code)
      .eq("product.product_status", "published").eq("product.is_gift_eligible", true)
      .eq("store.store_status", "active").eq("store.merchant.merchant_status", "active")
      .eq("store.merchant.verification_status", "verified").eq("store.merchant.agreement_status", "signed")
      .gte("price_checked_at", new Date(Date.now() - 86400000).toISOString())
      .gte("availability_checked_at", new Date(Date.now() - 86400000).toISOString())
      .or("valid_until.is.null,valid_until.gt." + new Date().toISOString()).maybeSingle();
    const selectedListing = listingResult.data as any;
    const selectedStore = Array.isArray(selectedListing?.store) ? selectedListing.store[0] : selectedListing?.store;
    const selectedMerchant = Array.isArray(selectedStore?.merchant) ? selectedStore.merchant[0] : selectedStore?.merchant;
    const variantResult = gift.gift_choice_mode === "restricted" && snapshot.type === "merchant_product" && snapshot.variant_id
      ? await service.from("marketplace_product_variants").select("id")
        .eq("id", snapshot.variant_id).eq("product_id", snapshot.product_id).eq("is_active", true).maybeSingle()
      : { data: null, error: null };
    const restrictedProductMismatch = gift.gift_choice_mode === "restricted" && (
      snapshot.type !== "merchant_product" ||
      selectedListing?.product_id !== snapshot.product_id ||
      (selectedListing?.variant_id ?? null) !== (snapshot.variant_id ?? null) ||
      (snapshot.variant_id != null && (variantResult.error || !variantResult.data)) ||
      selectedMerchant?.id !== snapshot.merchant_id ||
      BigInt(String(snapshot.retail_price_minor || "0")) !== BigInt(input.amountMinor)
    );
    if (listingResult.error || !selectedListing ||
        BigInt(String(selectedListing.retail_price_minor)) !== BigInt(input.amountMinor) ||
        restrictedProductMismatch) {
      return conflictResponse("This gift can only be redeemed for the selected product through the sender-approved merchant at its committed price. Choose an eligible branch of that merchant.", { requestId: context.requestId });
    }
  } else if (option.option_code === "partner_service_ng") {
    const offerId = input.details.offer_reference;
    const offerResult = await service.from("partner_service_offers")
      .select("id,provider_id,offer_status,currency_code,indicative_price_minor,provider:partner_service_providers!inner(provider_status,verification_status)")
      .eq("id", offerId).eq("offer_status", "published").eq("currency_code", gift.currency_code).maybeSingle();
    if (offerResult.error || !offerResult.data ||
        (gift.gift_choice_mode === "restricted" && snapshot.offer_id !== offerId)) {
      return conflictResponse("The selected partner experience is no longer available.", { requestId: context.requestId });
    }
    const offer = offerResult.data as any;
    const provider = Array.isArray(offer.provider) ? offer.provider[0] : offer.provider;
    const [agreement, availability] = await Promise.all([
      service.from("partner_service_agreements").select("id").eq("provider_id", offer.provider_id).eq("agreement_status", "active")
        .or("effective_from.is.null,effective_from.lte." + new Date().toISOString().slice(0,10))
        .or("effective_until.is.null,effective_until.gte." + new Date().toISOString().slice(0,10)).limit(1),
      service.from("partner_service_offer_availability").select("id").eq("offer_id", offer.id).eq("country_code", "NG").eq("availability_status", "available")
        .or("available_from.is.null,available_from.lte." + new Date().toISOString())
        .or("available_until.is.null,available_until.gt." + new Date().toISOString()).limit(1),
    ]);
    if (provider?.provider_status !== "active" || provider?.verification_status !== "verified" ||
        agreement.error || !agreement.data?.length || availability.error || !availability.data?.length ||
        offer.indicative_price_minor == null || BigInt(String(offer.indicative_price_minor)) !== BigInt(input.amountMinor)) {
      return conflictResponse("The selected partner experience is no longer available at that value.", { requestId: context.requestId });
    }
  } else if (gift.gift_choice_mode === "restricted" && snapshot.type === "value_service" && snapshot.option_id !== option.id) {
    return conflictResponse("This gift is restricted to the value service selected by the sender.", { requestId: context.requestId });
  }
  const detailSchema = (option.details_schema ?? {}) as Record<string, unknown>;
  const schemaFields = Array.isArray(detailSchema.fields) ? detailSchema.fields as Array<Record<string, unknown>> : [];
  const schemaFieldNames = new Set(schemaFields.map((field) => typeof field.name === "string" ? field.name : "").filter(Boolean));
  const allowedDetailsForOption = new Set<string>([
    ...(option.requires_phone ? ["phone_number"] : []),
    ...(option.requires_network ? ["network"] : []),
    ...(option.requires_offer ? ["offer_reference"] : []),
    ...schemaFieldNames,
  ]);
  if (Object.keys(input.details).some((key) => !allowedDetailsForOption.has(key))) {
    throw new ValidationError("Remove details that are not required by the selected redemption option.");
  }
  if ((option.requires_phone && !input.details.phone_number) ||
      (option.requires_network && !input.details.network) ||
      (option.requires_offer && !input.details.offer_reference)) {
    throw new ValidationError("Complete all details required by the selected redemption option.");
  }
  for (const field of schemaFields) {
    if (field.required === true && typeof field.name === "string" && !input.details[field.name]) {
      throw new ValidationError("Complete the required " + (typeof field.label === "string" ? field.label.toLowerCase() : "redemption") + " details.");
    }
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
        // Re-read the authoritative account after the reservation RPC rejects
        // the request. The RPC is the serialization boundary; this read is
        // informational only and never reserves or debits additional value.
        const accountResult = await service.from("gift_value_accounts")
          .select("balance_minor,reserved_balance_minor,currency_code,status")
          .eq("gift_id", giftResult.data.id)
          .maybeSingle();
        if (!accountResult.error && accountResult.data &&
            accountResult.data.status === "active") {
          const balance = BigInt(String(accountResult.data.balance_minor));
          const reserved = BigInt(String(accountResult.data.reserved_balance_minor));
          const available = balance > reserved ? balance - reserved : 0n;
          const itemPrice = BigInt(input.amountMinor);
          if (available < itemPrice && available > 0n) {
            const contribution = available;
            const shortfall = itemPrice - contribution;
            return errorResponse(
              "This item is above the available gift value. Gift contribution: " +
                contribution.toString() + " minor units; additional payment required: " +
                shortfall.toString() + " minor units. This balance breakdown is informational and may change before you retry. No payment has been taken. Recipient-approved top-up checkout is not enabled yet, so this item cannot be reserved.",
              {
                status: 409,
                code: "REDEMPTION_SHORTFALL_REQUIRES_APPROVAL",
                requestId: context.requestId,
                details: {
                  item_price_minor: itemPrice.toString(),
                  gift_contribution_minor: contribution.toString(),
                  shortfall_minor: shortfall.toString(),
                  available_gift_value_minor: available.toString(),
                  currency_code: String(accountResult.data.currency_code).trim(),
                  checkout_enabled: false,
                  payment_taken: false,
                  balance_is_informational: true,
                },
              },
            );
          }
        }
        return conflictResponse("This item costs more than the gift value currently available. No additional payment has been taken. Recipient-approved top-up checkout is not enabled yet, so the item cannot be reserved.", { requestId: context.requestId });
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
