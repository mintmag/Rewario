/**
 * Digital-gift-only redemption catalogue.
 * Includes approved merchant retail listings and contracted partner services.
 * It deliberately never reads the private Surprises supplier marketplace.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { resolveGiftRecipientRedemptionRegion } from "../_shared/gift-redemption-coverage.ts";
import { serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "gift-redemption-catalogue", limit: 60, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const url = new URL(request.url);
  const region = await resolveGiftRecipientRedemptionRegion(service, {
    countryCode: url.searchParams.get("country_code") || "NG",
    state: url.searchParams.get("state"),
    city: url.searchParams.get("city"),
  });
  const now = new Date();
  const nowIso = now.toISOString();
  const day = nowIso.slice(0, 10);
  const freshness = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

  const [merchantResult, partnerResult, agreementResult, availabilityResult, valueResult] = await Promise.all([
    service.from("marketplace_merchant_product_listings")
      .select("id,product_id,variant_id,retail_price_minor,currency_code,availability_status,price_checked_at,availability_checked_at,valid_until,product:marketplace_products!inner(id,product_name,short_description,product_status,is_gift_eligible),store:marketplace_merchant_stores!inner(id,store_name,address_line_1,city_id,store_status,city:cities!inner(id,name,slug,state:states!inner(code,name,country:countries!inner(iso2))),merchant:marketplace_merchants!inner(id,public_display_name,verification_status,agreement_status,merchant_status))")
      .eq("listing_status", "published").eq("availability_status", "available")
      .eq("gift_order_supported", true).gt("retail_price_minor", 0).eq("currency_code", "NGN")
      .eq("product.product_status", "published").eq("product.is_gift_eligible", true)
      .eq("store.store_status", "active")
      .eq("store.city.state.country.iso2", region.countryCode)
      .eq("store.merchant.merchant_status", "active")
      .eq("store.merchant.verification_status", "verified")
      .eq("store.merchant.agreement_status", "signed")
      .gte("price_checked_at", freshness).gte("availability_checked_at", freshness)
      .or("valid_until.is.null,valid_until.gt." + nowIso)
      .order("created_at", { ascending: false }).limit(100),
    service.from("partner_service_offers")
      .select("id,provider_id,offer_code,offer_name,offer_description,fulfilment_type,booking_mode,currency_code,indicative_price_minor,minimum_price_minor,maximum_price_minor,terms_and_conditions,restrictions,provider:partner_service_providers!inner(provider_name,provider_type,provider_status,verification_status),category:partner_service_categories!inner(category_name,service_type,is_active)")
      .eq("offer_status", "published").gt("indicative_price_minor", 0).eq("currency_code", "NGN")
      .eq("provider.provider_status", "active").eq("provider.verification_status", "verified")
      .eq("category.is_active", true).limit(100),
    service.from("partner_service_agreements")
      .select("provider_id,effective_from,effective_until")
      .eq("agreement_status", "active")
      .or("effective_from.is.null,effective_from.lte." + day)
      .or("effective_until.is.null,effective_until.gte." + day),
    service.from("partner_service_offer_availability")
      .select("offer_id,country_code,availability_status,state_code,city_code,available_from,available_until")
      .eq("country_code", "NG").eq("availability_status", "available")
      .or("available_from.is.null,available_from.lte." + nowIso)
      .or("available_until.is.null,available_until.gt." + nowIso),
    service.from("gift_redemption_options")
      .select("id,option_code,display_name,description,redemption_type,minimum_amount_minor,maximum_amount_minor,fulfillment_mode,requires_phone,requires_network,requires_offer,details_schema,display_order")
      .eq("is_enabled", true).eq("country_code", "NG").eq("currency_code", "NGN")
      .order("display_order", { ascending: true }).limit(100),
  ]);

  if (merchantResult.error || partnerResult.error || agreementResult.error || availabilityResult.error || valueResult.error) {
    return serviceUnavailableResponse("The digital gift redemption catalogue is temporarily unavailable.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  const variantIds = [...new Set((merchantResult.data ?? [])
    .map((row: any) => row.variant_id)
    .filter((id: unknown): id is string => typeof id === "string"))];
  const variantResult = variantIds.length
    ? await service.from("marketplace_product_variants")
      .select("id,variant_name,attributes,is_active")
      .in("id", variantIds).eq("is_active", true)
    : { data: [], error: null };
  if (variantResult.error) {
    return serviceUnavailableResponse("The digital gift product variants could not be verified.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }
  const activeVariants = new Map((variantResult.data ?? []).map((variant: any) => [variant.id, variant]));

  const enabledCodes = new Set((valueResult.data ?? []).map((row: any) => row.option_code));
  const merchantRouteEnabled = enabledCodes.has("merchant_voucher_ng");
  const partnerRouteEnabled = enabledCodes.has("partner_service_ng");
  const agreements = new Set((agreementResult.data ?? []).map((row: any) => row.provider_id));
  const availableOffers = new Set((availabilityResult.data ?? []).map((row: any) => row.offer_id));
  const merchants = (merchantRouteEnabled ? merchantResult.data ?? [] : []).map((row: any) => {
    const product = Array.isArray(row.product) ? row.product[0] : row.product;
    const store = Array.isArray(row.store) ? row.store[0] : row.store;
    const merchant = Array.isArray(store?.merchant) ? store.merchant[0] : store?.merchant;
    const city = Array.isArray(store?.city) ? store.city[0] : store?.city;
    const state = Array.isArray(city?.state) ? city.state[0] : city?.state;
    const country = Array.isArray(state?.country) ? state.country[0] : state?.country;
    return {
      id: row.id,
      product_id: product?.id,
      variant_id: row.variant_id ?? null,
      variant_name: row.variant_id ? activeVariants.get(row.variant_id)?.variant_name ?? null : null,
      variant_attributes: row.variant_id ? activeVariants.get(row.variant_id)?.attributes ?? {} : {},
      name: product?.product_name,
      description: product?.short_description,
      price_minor: String(row.retail_price_minor),
      currency: row.currency_code,
      merchant_name: merchant?.public_display_name,
      store_name: store?.store_name,
      store_address: store?.address_line_1,
      city_name: city?.name,
      state_name: state?.name,
      state_code: state?.code,
      country_code: country?.iso2,
      redemption_mode: "in_store",
      redemption_type: "merchant_product",
    };
  }).filter((row: any) => row.product_id && row.merchant_name && row.store_name &&
    (!row.variant_id || activeVariants.has(row.variant_id)));

  const partners = (partnerRouteEnabled ? partnerResult.data ?? [] : []).filter((row: any) =>
    agreements.has(row.provider_id) && availableOffers.has(row.id)
  ).map((row: any) => {
    const provider = Array.isArray(row.provider) ? row.provider[0] : row.provider;
    const category = Array.isArray(row.category) ? row.category[0] : row.category;
    return {
      id: row.id,
      code: row.offer_code,
      name: row.offer_name,
      description: row.offer_description,
      partner_name: provider?.provider_name,
      partner_type: provider?.provider_type,
      category: category?.category_name,
      service_type: category?.service_type,
      fulfilment_type: row.fulfilment_type,
      booking_mode: row.booking_mode,
      indicative_price_minor: row.indicative_price_minor == null ? null : String(row.indicative_price_minor),
      minimum_price_minor: row.minimum_price_minor == null ? null : String(row.minimum_price_minor),
      maximum_price_minor: row.maximum_price_minor == null ? null : String(row.maximum_price_minor),
      terms: row.terms_and_conditions,
      restrictions: row.restrictions,
      redemption_type: "partner_service",
    };
  });

  return successResponse({
    currency: "NGN",
    recipient_region: { country_code: region.countryCode, state_code: region.stateCode, state_name: region.stateName, city_name: region.cityName },
    coverage: { available: region.localAvailable, network_available: region.networkAvailable, eligible_merchant_locations: region.localMerchantLocationCount, network_merchant_locations: region.networkMerchantLocationCount },
    merchant_items: merchants,
    partner_services: partners,
    value_services: (valueResult.data ?? []).filter((row: any) => !["merchant_voucher_ng","partner_service_ng"].includes(row.option_code)),
    free_choice_available: true,
    catalogue_scope: "digital_gift_redemption_only",
  }, "Digital gift redemption catalogue loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "list-gift-redemption-catalogue", allowedMethods: ["GET"] });

Deno.serve(handler);
