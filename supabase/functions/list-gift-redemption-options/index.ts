/**
 * Recipient redemption options scoped to a verified gift session.
 * Free-choice gifts see eligible merchants, partners and enabled value services.
 * Restricted product gifts remain locked to the selected product, merchant and committed price,
 * while allowing the recipient to choose among that merchant’s eligible branches.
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
  await requireRateLimit({ policy: RATE_LIMIT, identifier: getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });

  const giftResult = await service.from("digital_gifts")
    .select("id,status,currency_code,currency_exponent,remaining_value_minor,expires_at,gift_choice_mode,selected_redemption_snapshot")
    .eq("gift_reference", input.giftReference).maybeSingle();
  if (giftResult.error) throw new Error("Gift redemption options could not be loaded.");
  const gift = giftResult.data;
  if (!gift || !["opened","partially_redeemed"].includes(gift.status) || BigInt(String(gift.remaining_value_minor)) <= 0n ||
      (gift.expires_at && new Date(gift.expires_at).getTime() <= Date.now())) {
    return notFoundResponse("The gift or redemption session is unavailable.", { requestId: context.requestId });
  }

  const tokenHash = await sha256Hex(input.accessToken);
  const sessionResult = await service.from("gift_access_sessions")
    .select("id").eq("gift_id", gift.id).eq("access_token_hash", tokenHash)
    .eq("session_scope", "redemption").eq("session_status", "active")
    .is("revoked_at", null).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (sessionResult.error) throw new Error("Redemption authorization could not be checked.");
  if (!sessionResult.data) return notFoundResponse("The gift or redemption session is unavailable.", { requestId: context.requestId });

  const optionsResult = await service.from("gift_redemption_options")
    .select("id,option_code,display_name,description,redemption_type,country_code,currency_code,minimum_amount_minor,maximum_amount_minor,requires_phone,requires_network,requires_offer,details_schema,display_order")
    .eq("is_enabled", true).eq("country_code", "NG").eq("currency_code", gift.currency_code)
    .order("display_order", { ascending: true });
  if (optionsResult.error) throw new Error("Redemption options could not be loaded.");

  const now = new Date();
  const nowIso = now.toISOString();
  const day = nowIso.slice(0, 10);
  const freshness = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const snapshot = (gift.selected_redemption_snapshot ?? {}) as Record<string, any>;
  const mode = gift.gift_choice_mode === "restricted" ? "restricted" : "free_choice";

  let merchantItems: any[] = [];
  let partnerServices: any[] = [];
  const optionCodes = new Set((optionsResult.data ?? []).map((item: any) => item.option_code));
  const shouldLoadMerchant = mode === "free_choice" || snapshot.type === "merchant_product";
  const shouldLoadPartner = mode === "free_choice" || snapshot.type === "partner_service";

  if (shouldLoadMerchant && optionCodes.has("merchant_voucher_ng")) {
    let query = service.from("marketplace_merchant_product_listings")
      .select("id,product_id,variant_id,retail_price_minor,currency_code,valid_until,product:marketplace_products!inner(product_name,short_description,product_status,is_gift_eligible),store:marketplace_merchant_stores!inner(id,store_name,address_line_1,store_status,city:cities!inner(name,state:states!inner(code,name)),merchant:marketplace_merchants!inner(id,public_display_name,merchant_status,verification_status,agreement_status))")
      .eq("listing_status", "published").eq("availability_status", "available")
      .eq("gift_order_supported", true).gt("retail_price_minor", 0).eq("currency_code", gift.currency_code)
      .eq("product.product_status", "published").eq("product.is_gift_eligible", true)
      .eq("store.store_status", "active").eq("store.merchant.merchant_status", "active")
      .eq("store.merchant.verification_status", "verified").eq("store.merchant.agreement_status", "signed")
      .gte("price_checked_at", freshness).gte("availability_checked_at", freshness)
      .or("valid_until.is.null,valid_until.gt." + nowIso).limit(100);
    if (mode === "restricted" && snapshot.type === "merchant_product") {
      // The sender locks the product, merchant and committed price—not one branch.
      // The recipient may choose another eligible branch of that same merchant.
      query = query.eq("product_id", String(snapshot.product_id || ""))
        .eq("retail_price_minor", String(snapshot.retail_price_minor || ""))
        .eq("store.merchant.id", String(snapshot.merchant_id || ""));
      query = snapshot.variant_id
        ? query.eq("variant_id", String(snapshot.variant_id))
        : query.is("variant_id", null);
    }
    const result = await query;
    if (result.error) throw new Error("Eligible merchant redemption items could not be loaded.");
    merchantItems = (result.data ?? []).map((row: any) => {
      const product = Array.isArray(row.product) ? row.product[0] : row.product;
      const store = Array.isArray(row.store) ? row.store[0] : row.store;
      const merchant = Array.isArray(store?.merchant) ? store.merchant[0] : store?.merchant;
      const city = Array.isArray(store?.city) ? store.city[0] : store?.city;
      const state = Array.isArray(city?.state) ? city.state[0] : city?.state;
      return {
        id: row.id, product_id: row.product_id, variant_id: row.variant_id ?? null, merchant_id: merchant?.id, store_id: store?.id,
        name: product?.product_name, description: product?.short_description,
        variant_name: mode === "restricted" ? snapshot.variant_name ?? null : null,
        variant_attributes: mode === "restricted" ? snapshot.variant_attributes ?? {} : {},
        merchant_name: merchant?.public_display_name, store_name: store?.store_name,
        store_address: store?.address_line_1, city_name: city?.name, state_name: state?.name,
        state_code: state?.code, price_minor: String(row.retail_price_minor), currency: row.currency_code,
      };
    }).filter((row: any) => row.name && row.merchant_name && row.store_name &&
      (mode !== "restricted" || row.merchant_id === snapshot.merchant_id));
  }

  if (shouldLoadPartner && optionCodes.has("partner_service_ng")) {
    const [offerResult, agreementResult, availabilityResult] = await Promise.all([
      service.from("partner_service_offers")
        .select("id,provider_id,offer_code,offer_name,offer_description,fulfilment_type,booking_mode,currency_code,indicative_price_minor,minimum_price_minor,maximum_price_minor,terms_and_conditions,restrictions,provider:partner_service_providers!inner(provider_name,provider_type,provider_status,verification_status),category:partner_service_categories!inner(category_name,service_type,is_active)")
        .eq("offer_status", "published").gt("indicative_price_minor", 0).eq("currency_code", gift.currency_code)
        .eq("provider.provider_status", "active").eq("provider.verification_status", "verified")
        .eq("category.is_active", true).limit(100),
      service.from("partner_service_agreements").select("provider_id")
        .eq("agreement_status", "active")
        .or("effective_from.is.null,effective_from.lte." + day)
        .or("effective_until.is.null,effective_until.gte." + day),
      service.from("partner_service_offer_availability").select("offer_id")
        .eq("country_code", "NG").eq("availability_status", "available")
        .or("available_from.is.null,available_from.lte." + nowIso)
        .or("available_until.is.null,available_until.gt." + nowIso),
    ]);
    if (offerResult.error || agreementResult.error || availabilityResult.error) throw new Error("Eligible partner experiences could not be loaded.");
    const agreements = new Set((agreementResult.data ?? []).map((row: any) => row.provider_id));
    const available = new Set((availabilityResult.data ?? []).map((row: any) => row.offer_id));
    partnerServices = (offerResult.data ?? []).filter((row: any) =>
      agreements.has(row.provider_id) && available.has(row.id) &&
      (mode !== "restricted" || row.id === snapshot.offer_id)
    ).map((row: any) => {
      const provider = Array.isArray(row.provider) ? row.provider[0] : row.provider;
      const category = Array.isArray(row.category) ? row.category[0] : row.category;
      return {
        id: row.id, name: row.offer_name, description: row.offer_description,
        partner_name: provider?.provider_name, category: category?.category_name,
        indicative_price_minor: row.indicative_price_minor == null ? null : String(row.indicative_price_minor),
        minimum_price_minor: row.minimum_price_minor == null ? null : String(row.minimum_price_minor),
        maximum_price_minor: row.maximum_price_minor == null ? null : String(row.maximum_price_minor),
        fulfilment_type: row.fulfilment_type, booking_mode: row.booking_mode,
        terms: row.terms_and_conditions, restrictions: row.restrictions,
      };
    });
  }

  let options = optionsResult.data ?? [];
  if (mode === "restricted") {
    if (snapshot.type === "merchant_product") options = options.filter((item: any) => item.option_code === "merchant_voucher_ng");
    else if (snapshot.type === "partner_service") options = options.filter((item: any) => item.option_code === "partner_service_ng");
    else if (snapshot.type === "value_service") options = options.filter((item: any) => item.id === snapshot.option_id);
    else options = [];
  }
  options = options.map((item: any) => {
    const detailsSchema = { ...(item.details_schema ?? {}) };
    if (item.option_code === "merchant_voucher_ng") {
      detailsSchema.offers = merchantItems.map((offer) => ({
        value: offer.id,
        amount_minor: offer.price_minor,
        label: offer.name + (offer.variant_name ? " · " + offer.variant_name : "") + " · " + offer.merchant_name + " · " + offer.store_name +
          (offer.city_name ? " · " + offer.city_name : "") + " · ₦" + (Number(offer.price_minor) / 100).toLocaleString("en-NG"),
      }));
    }
    if (item.option_code === "partner_service_ng") {
      detailsSchema.offers = partnerServices.map((offer) => ({
        value: offer.id,
        amount_minor: offer.indicative_price_minor,
        label: offer.name + " · " + offer.partner_name + (offer.indicative_price_minor ? " · ₦" + (Number(offer.indicative_price_minor) / 100).toLocaleString("en-NG") : ""),
      }));
    }
    return { ...item, details_schema: detailsSchema };
  }).filter((item: any) => !item.option_code.endsWith("_ng") ||
    (item.option_code === "merchant_voucher_ng" ? merchantItems.length > 0 :
     item.option_code === "partner_service_ng" ? partnerServices.length > 0 : true));

  const touchResult = await service.from("gift_access_sessions")
    .update({ last_used_at: nowIso }).eq("id", sessionResult.data.id);
  if (touchResult.error) throw new Error("Redemption session could not be refreshed.");

  return successResponse({
    gift_reference: input.giftReference,
    gift_choice_mode: mode,
    selected_redemption: mode === "restricted" ? snapshot : null,
    remaining_value_minor: String(gift.remaining_value_minor),
    currency_code: gift.currency_code,
    currency_exponent: gift.currency_exponent,
    merchant_items: merchantItems,
    partner_services: partnerServices,
    options,
  }, "Available gift redemption options loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "list-gift-redemption-options", allowedMethods: ["POST"] });

Deno.serve(handler);
