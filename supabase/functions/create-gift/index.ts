/**
 * Rewario — Create Gift Draft Edge Function.
 *
 * Creates an unfunded digital-gift draft only.
 * Payment creation/verification, gift-value issuance, credential delivery,
 * activation, rewards and notification delivery remain separate stages.
 * Recipient contact notifications require an explicit sender attestation.
 */

import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import {
  beginIdempotentOperation,
  completeIdempotentOperation,
  failIdempotentOperation,
  type IdempotencyExecution,
} from "../_shared/idempotency.ts";
import {
  createGiftReference,
  createUnissuedCredentialHash,
  parseGiftDraftInput,
} from "../_shared/gift-creation.ts";
import { resolveGiftRecipientRedemptionRegion } from "../_shared/gift-redemption-coverage.ts";
import {
  getUserRateLimitIdentifier,
  requireRateLimit,
  type RateLimitPolicy,
} from "../_shared/rate-limit.ts";
import {
  createSupabaseIdempotencyStore,
  createSupabaseRateLimitStore,
} from "../_shared/persistent-stores.ts";
import {
  createSupabaseServiceRoleClient,
  createSupabaseUserClient,
} from "../_shared/supabase.ts";
import {
  parseJsonRequest,
  ValidationError,
} from "../_shared/validation.ts";
import {
  createdResponse,
  jsonResponse,
} from "../_shared/response.ts";

const GIFT_CREATE_RATE_LIMIT: RateLimitPolicy = {
  name: "gift-create",
  limit: 10,
  windowSeconds: 300,
};

interface CreatedGift {
  id: string;
  gift_reference: string;
  status: string;
  original_value_minor: string | number;
  currency_code: string;
  created_at: string;
  sender_user_id: string;
}

function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("Idempotency-Key")?.trim();

  if (
    !key ||
    key.length < 16 ||
    key.length > 200 ||
    !/^[A-Za-z0-9._:-]+$/.test(key)
  ) {
    throw new ValidationError(
      "A valid Idempotency-Key header is required.",
      [{
        path: "headers.Idempotency-Key",
        message: "Provide a unique key containing 16–200 safe characters.",
      }],
    );
  }

  return key;
}

function toPublicGift(gift: CreatedGift, amountDecimal: string) {
  return {
    gift_id: gift.id,
    gift_reference: gift.gift_reference,
    status: gift.status,
    amount: amountDecimal,
    currency: gift.currency_code.trim(),
    country: "NG",
    funding_status: "unfunded",
    value_available_for_redemption: false,
    next_step: "payment_required",
    created_at: gift.created_at,
  };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 32 * 1024);
  const input = parseGiftDraftInput(body);
  const idempotencyKey = requireIdempotencyKey(request);

  const serviceClient = createSupabaseServiceRoleClient();
  const rateLimitStore = createSupabaseRateLimitStore(serviceClient);
  const idempotencyStore = createSupabaseIdempotencyStore(serviceClient);

  await requireRateLimit({
    policy: GIFT_CREATE_RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: rateLimitStore,
  });

  const decision = await beginIdempotentOperation<ReturnType<typeof toPublicGift>>({
    key: idempotencyKey,
    operation: "create-gift-draft",
    userId: user.id,
    requestBody: body,
    store: idempotencyStore,
  });

  if (decision.status === "replay") {
    return jsonResponse({
      success: true,
      message: "Gift draft already created.",
      data: decision.responseBody,
      requestId: context.requestId,
    }, {
      status: decision.responseStatus,
      requestId: context.requestId,
    });
  }

  const execution: IdempotencyExecution<unknown> = decision;
  const giftReference = createGiftReference(execution.keyHash);
  let giftMayHaveCommitted = false;

  try {
    const [countryResult, currencyResult] = await Promise.all([
      serviceClient
        .from("countries")
        .select("id,currency_code")
        .eq("iso2", "NG")
        .eq("is_active", true)
        .maybeSingle(),
      serviceClient
        .from("currencies")
        .select("currency_code,minor_unit_exponent")
        .eq("currency_code", "NGN")
        .eq("is_active", true)
        .maybeSingle(),
    ]);

    if (countryResult.error || !countryResult.data) {
      throw new Error("The Nigeria country configuration is unavailable.");
    }

    if (currencyResult.error || !currencyResult.data) {
      throw new Error("The NGN currency configuration is unavailable.");
    }

    if (countryResult.data.currency_code?.trim() !== "NGN") {
      throw new Error("Nigeria's configured default currency is inconsistent.");
    }

    const countryId = countryResult.data.id as string;
    const currencyCode = currencyResult.data.currency_code as string;
    const currencyExponent = currencyResult.data.minor_unit_exponent as number;

    if (currencyCode.trim() !== "NGN" || currencyExponent !== 2) {
      throw new Error("The active NGN currency precision configuration is inconsistent.");
    }

    const existingResult = await serviceClient
      .from("digital_gifts")
      .select("id,gift_reference,status,original_value_minor,currency_code,created_at,sender_user_id")
      .eq("gift_reference", giftReference)
      .maybeSingle();

    if (existingResult.error) {
      throw new Error("Unable to verify the gift creation record.");
    }

    let gift: CreatedGift;

    if (existingResult.data) {
      gift = existingResult.data as CreatedGift;

      if (
        gift.sender_user_id !== user.id ||
        String(gift.original_value_minor) !== input.amount.amountMinor.toString() ||
        gift.currency_code.trim() !== "NGN"
      ) {
        throw new Error("The gift reference is already associated with different data.");
      }

      giftMayHaveCommitted = true;
    } else {
      const redemptionRegion = await resolveGiftRecipientRedemptionRegion(serviceClient, {
        countryCode: input.recipientCountryCode,
        state: input.recipientState,
        city: input.recipientCity,
      });
      if (!redemptionRegion.localAvailable && !input.recipientLocationAcknowledged) {
        throw new ValidationError("We do not currently have an eligible redemption merchant in " + redemptionRegion.cityName + ", " + redemptionRegion.stateName + ". The recipient can still redeem at another eligible Rewario merchant location in the network. Confirm that you understand this to continue.");
      }
      // Consumer Digital Gifts always use the Rewario Signature envelope.
      // Consumer Digital Gifts always use the Rewario Signature envelope. The sender selects an inner-card design; the envelope is never selectable:
      // every personal gift uses the official Rewario Signature envelope and seal.
      const designResult = await serviceClient.from("gift_card_designs")
        .select("id,design_code,design_name,design_version,aspect_ratio,layout_config,theme_config,typography_config,decoration_config")
        .eq("id", input.designId)
        .contains("supported_contexts", ["digital_gift"])
        .eq("is_active", true)
        .eq("publication_status", "published")
        .or("available_from.is.null,available_from.lte." + new Date().toISOString())
        .or("available_until.is.null,available_until.gt." + new Date().toISOString())
        .maybeSingle();
      if (designResult.error || !designResult.data) {
        throw new ValidationError("The selected Rewario card design is not available.", [
          { path: "design_id", message: "Choose a currently published digital card design." },
        ]);
      }
      const selectedCardDesign = designResult.data;
      let selectedRedemptionSnapshot: Record<string, unknown> = {};
      if (input.giftChoiceMode === "restricted") {
        const selectedId = input.restrictedRedemptionId!;
        if (input.restrictedRedemptionType === "merchant_product") {
          if (!redemptionRegion.networkEligibleListingIds.includes(selectedId)) {
            throw new ValidationError("The selected merchant item is not currently available in Rewario’s participating merchant network. Refresh the catalogue and try again.");
          }
          const listingResult = await serviceClient.from("marketplace_merchant_product_listings")
            .select("id,product_id,variant_id,retail_price_minor,currency_code,availability_status,listing_status,gift_order_supported,valid_until,product:marketplace_products!inner(product_name,product_status,is_gift_eligible),store:marketplace_merchant_stores!inner(id,store_name,address_line_1,city_id,store_status,merchant:marketplace_merchants!inner(id,public_display_name,merchant_status,verification_status,agreement_status))")
            .eq("id", selectedId).eq("listing_status", "published")
            .eq("availability_status", "available").eq("gift_order_supported", true)
            .gt("retail_price_minor", 0).eq("currency_code", "NGN")
            .gte("price_checked_at", new Date(Date.now() - 86400000).toISOString())
            .gte("availability_checked_at", new Date(Date.now() - 86400000).toISOString())
            .or("valid_until.is.null,valid_until.gt." + new Date().toISOString()).maybeSingle();
          if (listingResult.error || !listingResult.data) throw new ValidationError("The selected merchant item is no longer available.");
          const listing = listingResult.data as any;
          let selectedVariant: Record<string, unknown> | null = null;
          if (listing.variant_id) {
            const variantResult = await serviceClient.from("marketplace_product_variants")
              .select("id,product_id,variant_name,attributes,is_active")
              .eq("id", listing.variant_id).eq("product_id", listing.product_id).eq("is_active", true)
              .maybeSingle();
            if (variantResult.error || !variantResult.data) {
              throw new ValidationError("The selected product variant is no longer active. Refresh the catalogue and try again.");
            }
            selectedVariant = variantResult.data as Record<string, unknown>;
          }
          const product = Array.isArray(listing.product) ? listing.product[0] : listing.product;
          const store = Array.isArray(listing.store) ? listing.store[0] : listing.store;
          const merchant = Array.isArray(store?.merchant) ? store.merchant[0] : store?.merchant;
          if (!product || product.product_status !== "published" || !product.is_gift_eligible ||
              !store || store.store_status !== "active" || !merchant || merchant.merchant_status !== "active" ||
              merchant.verification_status !== "verified" || merchant.agreement_status !== "signed" ||
              (listing.valid_until && new Date(listing.valid_until).getTime() <= Date.now()) ||
              BigInt(String(listing.retail_price_minor)) !== input.amount.amountMinor) {
            throw new ValidationError("The merchant item is not eligible at the entered gift value. Refresh the catalogue and try again.");
          }
          const merchantOption = await serviceClient.from("gift_redemption_options").select("id,option_code")
            .eq("option_code", "merchant_voucher_ng").eq("is_enabled", true).eq("country_code", "NG").eq("currency_code", "NGN").maybeSingle();
          if (merchantOption.error || !merchantOption.data) throw new ValidationError("Merchant gift redemption is not enabled yet.");
          selectedRedemptionSnapshot = {
            type: "merchant_product", option_id: merchantOption.data.id, option_code: merchantOption.data.option_code,
            listing_id: listing.id, product_id: listing.product_id, variant_id: listing.variant_id ?? null, merchant_id: merchant.id,
            product_name: product.product_name,
            variant_name: selectedVariant?.variant_name ?? null,
            variant_attributes: selectedVariant?.attributes ?? {},
            merchant_name: merchant.public_display_name,
            store_id: store.id, store_name: store.store_name,
            store_address: store.address_line_1, retail_price_minor: String(listing.retail_price_minor),
            merchant_lock: "same_merchant_product_variant_at_committed_price",
            currency_code: "NGN", redemption_mode: "in_store",
          };
        } else if (input.restrictedRedemptionType === "partner_service") {
          const offerResult = await serviceClient.from("partner_service_offers")
            .select("id,provider_id,offer_code,offer_name,offer_status,currency_code,indicative_price_minor,provider:partner_service_providers!inner(provider_name,provider_status,verification_status),category:partner_service_categories(category_name,service_type)")
            .eq("id", selectedId).eq("offer_status", "published").eq("currency_code", "NGN").maybeSingle();
          if (offerResult.error || !offerResult.data) throw new ValidationError("The selected partner experience is no longer available.");
          const offer = offerResult.data as any;
          const provider = Array.isArray(offer.provider) ? offer.provider[0] : offer.provider;
          const [agreement, availability] = await Promise.all([
            serviceClient.from("partner_service_agreements").select("id")
              .eq("provider_id", offer.provider_id).eq("agreement_status", "active")
              .or("effective_from.is.null,effective_from.lte." + new Date().toISOString().slice(0,10))
              .or("effective_until.is.null,effective_until.gte." + new Date().toISOString().slice(0,10)).limit(1),
            serviceClient.from("partner_service_offer_availability").select("id")
              .eq("offer_id", offer.id).eq("country_code", "NG").eq("availability_status", "available")
              .or("available_from.is.null,available_from.lte." + new Date().toISOString())
              .or("available_until.is.null,available_until.gt." + new Date().toISOString()).limit(1),
          ]);
          if (provider?.provider_status !== "active" || provider?.verification_status !== "verified" ||
              agreement.error || !agreement.data?.length || availability.error || !availability.data?.length ||
              offer.indicative_price_minor == null || BigInt(String(offer.indicative_price_minor)) !== input.amount.amountMinor) {
            throw new ValidationError("The selected partner experience needs a current active agreement, availability and confirmed matching value.");
          }
          const category = Array.isArray(offer.category) ? offer.category[0] : offer.category;
          const partnerOption = await serviceClient.from("gift_redemption_options").select("id,option_code")
            .eq("option_code", "partner_service_ng").eq("is_enabled", true).eq("country_code", "NG").eq("currency_code", "NGN").maybeSingle();
          if (partnerOption.error || !partnerOption.data) throw new ValidationError("Partner experience redemption is not enabled yet.");
          selectedRedemptionSnapshot = {
            type: "partner_service", option_id: partnerOption.data.id, option_code: partnerOption.data.option_code,
            offer_id: offer.id, offer_code: offer.offer_code,
            offer_name: offer.offer_name, partner_name: provider.provider_name,
            category: category?.category_name, service_type: category?.service_type,
            indicative_price_minor: String(offer.indicative_price_minor), currency_code: "NGN",
          };
        } else {
          const optionResult = await serviceClient.from("gift_redemption_options")
            .select("id,option_code,display_name,redemption_type,minimum_amount_minor,maximum_amount_minor,details_schema")
            .eq("id", selectedId).eq("is_enabled", true).eq("country_code", "NG").eq("currency_code", "NGN").maybeSingle();
          if (optionResult.error || !optionResult.data) throw new ValidationError("The selected airtime, data or utility gift option is not enabled.");
          const option = optionResult.data;
          const minimum = option.minimum_amount_minor == null ? null : BigInt(String(option.minimum_amount_minor));
          const maximum = option.maximum_amount_minor == null ? null : BigInt(String(option.maximum_amount_minor));
          if ((minimum !== null && input.amount.amountMinor < minimum) || (maximum !== null && input.amount.amountMinor > maximum)) {
            throw new ValidationError("The gift value is outside the selected value-service limits.");
          }
          selectedRedemptionSnapshot = {
            type: "value_service", option_id: option.id, option_code: option.option_code,
            display_name: option.display_name, redemption_type: option.redemption_type,
            details_schema: option.details_schema, amount_minor: input.amount.amountMinor.toString(), currency_code: "NGN",
          };
        }
      }
      const cardDesignSnapshot = {
        id: selectedCardDesign.id,
        code: selectedCardDesign.design_code,
        name: selectedCardDesign.design_name,
        version: selectedCardDesign.design_version,
        aspect_ratio: selectedCardDesign.aspect_ratio,
        layout: selectedCardDesign.layout_config,
        theme: selectedCardDesign.theme_config,
        typography: selectedCardDesign.typography_config,
        decoration: selectedCardDesign.decoration_config,
        rewario_logo_required: true,
        rewario_logo_placement: "back",
      };
      const signatureEnvelopeSnapshot = {
        design_code: "rewario_signature",
        artwork_path: "/assets/images/brand/signature-envelope-closed.svg",
        seal_path: "/assets/images/brand/envelope-seal.svg",
        customer_selectable: false,
        rewario_identity_required: true,
      };
      const [revealPinHash, redemptionSecretHash] = await Promise.all([
        createUnissuedCredentialHash(),
        createUnissuedCredentialHash(),
      ]);

      const insertResult = await serviceClient
        .from("digital_gifts")
        .insert({
          sender_user_id: user.id,
          country_id: countryId,
          currency_code: currencyCode,
          currency_exponent: currencyExponent,
          gift_reference: giftReference,
          original_value_minor: input.amount.amountMinor.toString(),
          remaining_value_minor: "0",
          reveal_pin_hash: revealPinHash,
          redemption_secret_hash: redemptionSecretHash,
          sender_message: input.senderMessage ?? null,
          recipient_name: input.recipientName ?? null,
          recipient_country_code: redemptionRegion.countryCode,
          recipient_state_code: redemptionRegion.stateCode,
          recipient_city: redemptionRegion.cityName,
          recipient_location_snapshot: {
            country_code: redemptionRegion.countryCode,
            state_code: redemptionRegion.stateCode,
            state_name: redemptionRegion.stateName,
            city_id: redemptionRegion.cityId,
            city_name: redemptionRegion.cityName,
            coverage_verified_at: new Date().toISOString(),
            eligible_merchant_locations: redemptionRegion.localMerchantLocationCount,
            eligible_partner_services: redemptionRegion.localPartnerServiceCount,
            network_merchant_locations: redemptionRegion.networkMerchantLocationCount,
            network_partner_services: redemptionRegion.networkPartnerServiceCount,
            local_redemption_available: redemptionRegion.localAvailable,
            network_redemption_available: redemptionRegion.networkAvailable,
          },
          recipient_email: input.recipientEmail ?? null,
          recipient_whatsapp_phone: input.recipientWhatsappPhone ?? null,
          recipient_sms_phone: input.recipientSmsPhone ?? null,
          sender_display_mode: input.senderDisplayMode,
          sender_display_name: input.senderDisplayName ?? null,
          company_name: input.companyName ?? null,
          company_logo_url: input.companyLogoUrl ?? null,
          scheduled_delivery_at: input.scheduledDeliveryAt ?? null,
          design_id: selectedCardDesign.id,
          design_version: selectedCardDesign.design_version,
          design_snapshot: {
            inner_card: cardDesignSnapshot,
            digital_envelope: signatureEnvelopeSnapshot,
          },
          design_selected_at: new Date().toISOString(),
          gift_choice_mode: input.giftChoiceMode,
          selected_redemption_snapshot: selectedRedemptionSnapshot,
          status: "draft",
        })
        .select("id,gift_reference,status,original_value_minor,currency_code,created_at,sender_user_id")
        .single();

      if (insertResult.error || !insertResult.data) {
        throw new Error("The gift draft could not be created.");
      }

      gift = insertResult.data as CreatedGift;
      giftMayHaveCommitted = true;
    }

    // Consent is opt-in and recorded separately for each supplied recipient
    // channel. A retry uses the same gift and the unique gift/channel key.
    const consentResult = await serviceClient.rpc("record_gift_notification_consent", {
      p_gift_id: gift.id,
      p_sender_user_id: user.id,
      p_attested: input.recipientNotificationConsent,
    });
    if (consentResult.error || !consentResult.data) {
      throw new Error("Recipient notification consent could not be recorded safely.");
    }

    // If this fails after insertion, keep the idempotency lease processing.
    // A retry can recover the same gift using its deterministic reference.
    const audit = createAuditService(serviceClient);
    await audit.record({
      category: "gift",
      action: "created",
      outcome: "success",
      actor: {
        type: "customer",
        id: user.id,
      },
      resource: {
        type: "gift",
        id: gift.id,
        name: gift.gift_reference,
      },
      description: "Customer created an unfunded digital gift draft.",
      request: {
        requestId: context.requestId,
        correlationId: context.requestId,
        method: request.method,
        path: new URL(request.url).pathname,
      },
      metadata: {
        country: "NG",
        currency: "NGN",
        amount_minor: input.amount.amountMinor.toString(),
        funding_status: "unfunded",
        gift_status: gift.status,
        recipient_notification_consent: input.recipientNotificationConsent,
        recipient_notification_channels_recorded:
          (consentResult.data as Record<string, unknown>).channels_recorded ?? 0,
      },
    });

    const responseData = toPublicGift(gift, input.amountDecimal);

    await completeIdempotentOperation(
      execution,
      idempotencyStore,
      201,
      responseData,
    );

    return createdResponse(
      responseData,
      "Your Rewario gift draft has been created. Payment is still required.",
      { requestId: context.requestId },
    );
  } catch (error) {
    if (!giftMayHaveCommitted) {
      // Resolve an uncertain network outcome before releasing the claim.
      try {
        const recovery = await serviceClient
          .from("digital_gifts")
          .select("id")
          .eq("gift_reference", giftReference)
          .eq("sender_user_id", user.id)
          .maybeSingle();

        // A confirmed absence releases the claim; a query error keeps the
        // claim processing so a later retry can safely reconcile the result.
        giftMayHaveCommitted = recovery.error
          ? true
          : Boolean(recovery.data);
      } catch {
        giftMayHaveCommitted = true;
      }
    }

    if (!giftMayHaveCommitted) {
      await failIdempotentOperation(execution, idempotencyStore)
        .catch(() => undefined);
    }

    throw error;
  }
}, {
  functionName: "create-gift",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
