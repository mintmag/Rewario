/**
 * Rewario — Quote a digital gift composition.
 *
 * Quotes are generated only from server-owned catalogue and merchant data.
 * This endpoint never creates a gift, reserves/debits funds or reports payment.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { jsonResponse } from "../_shared/response.ts";
import {
  assertMarketplaceGiftProductEligible,
  assertValidDigitalGiftQuote,
  parseDigitalGiftComposition,
  type DigitalGiftQuoteLine,
  type DigitalGiftServerQuote,
} from "../_shared/digital-gift-composition.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "digital-gift-quote", limit: 20, windowSeconds: 300 };
const FRESHNESS_MS = 15 * 60 * 1000;
const QUOTE_TTL_MS = 10 * 60 * 1000;

function amountToMinor(amount: string): bigint {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function quoteId(): string {
  return `quote_${crypto.randomUUID().replaceAll("-", "")}`;
}

const handler = createEdgeHandler(async (request, context) => {
  if (request.method !== "POST") {
    return jsonResponse({ success: false, message: "Method not allowed.", requestId: context.requestId }, { status: 405, requestId: context.requestId });
  }
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 12 * 1024);
  if (body === null || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body as Record<string, unknown>).length !== 1 ||
      !("composition" in body)) {
    throw new ValidationError("Provide one digital gift composition.");
  }
  const composition = parseDigitalGiftComposition((body as Record<string, unknown>).composition);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  let subtotal: bigint;
  let lines: DigitalGiftQuoteLine[];
  const route = composition.route;

  if (route.route === "rewario_credits") {
    subtotal = amountToMinor(route.amount);
    lines = [{ code: "rewario-credits", amount_minor: subtotal.toString(), currency_code: "NGN", description: "Rewario Credits gift value" }];
  } else if (route.route === "merchant_product") {
    const [listingResult, storeResult, cityResult] = await Promise.all([
      service.from("marketplace_merchant_product_listings")
        .select("id,store_id,product_id,listing_reference,retail_price_minor,currency_code,availability_status,fulfilment_modes,gift_order_supported,listing_status,price_checked_at,availability_checked_at,valid_until")
        .eq("id", route.listing_id).maybeSingle(),
      service.from("marketplace_merchant_stores")
        .select("id,merchant_id,store_name,address_line_1,address_line_2,city_id,store_status")
        .eq("id", route.store_id).maybeSingle(),
      service.from("cities").select("id,slug,name,is_active").eq("id", route.recipient_city_id).maybeSingle(),
    ]);
    if (listingResult.error || storeResult.error || cityResult.error) {
      throw new Error("Merchant availability could not be verified.");
    }
    const listing = listingResult.data;
    const store = storeResult.data;
    const city = cityResult.data;
    if (!listing || !store || !city || city.is_active !== true ||
        listing.store_id !== store.id || store.city_id !== city.id ||
        store.store_status !== "active" || listing.listing_status !== "published" ||
        listing.availability_status !== "available" || listing.gift_order_supported !== true ||
        !Array.isArray(listing.fulfilment_modes) || !listing.fulfilment_modes.includes("collection") ||
        String(listing.currency_code).trim() !== "NGN" ||
        !Number.isSafeInteger(Number(listing.retail_price_minor)) || Number(listing.retail_price_minor) <= 0) {
      throw new ValidationError("That product is not currently available for gift collection at the selected store.");
    }
    // A published merchant listing must not override the underlying product's
    // own publication or gifting eligibility controls.
    const productResult = await service.from("marketplace_products")
      .select("id,product_name,product_status,is_gift_eligible,is_marketplace_eligible")
      .eq("id", listing.product_id)
      .maybeSingle();
    if (productResult.error) {
      throw new Error("The merchant product catalogue could not be verified.");
    }
    let product: { product_name: string };
    try {
      assertMarketplaceGiftProductEligible(productResult.data);
      product = productResult.data;
    } catch {
      throw new ValidationError("This product is not approved for Rewario gifting at the moment.");
    }
    const [merchantResult, availabilityResult] = await Promise.all([
      service.from("marketplace_merchants")
        .select("id,public_display_name,verification_status,agreement_status,merchant_status")
        .eq("id", store.merchant_id).maybeSingle(),
      service.from("marketplace_product_availability")
        .select("id,availability_status,collection_supported,gift_order_supported,is_active,available_from,available_until")
        .eq("product_id", listing.product_id)
        .eq("city_code", city.slug)
        .eq("country_code", "NG")
        .eq("availability_status", "available")
        .eq("collection_supported", true)
        .eq("gift_order_supported", true)
        .eq("is_active", true)
        .limit(1),
    ]);
    const merchant = merchantResult.data;
    const availability = availabilityResult.data?.[0];
    const now = Date.now();
    const priceChecked = listing.price_checked_at ? Date.parse(listing.price_checked_at) : 0;
    const availabilityChecked = listing.availability_checked_at ? Date.parse(listing.availability_checked_at) : 0;
    const listingValidUntil = listing.valid_until ? Date.parse(listing.valid_until) : 0;
    const availabilityFrom = availability?.available_from ? Date.parse(availability.available_from) : Number.NEGATIVE_INFINITY;
    const availabilityUntil = availability?.available_until ? Date.parse(availability.available_until) : Number.POSITIVE_INFINITY;
    if (merchantResult.error || availabilityResult.error || !merchant || !availability ||
        merchant.verification_status !== "verified" || merchant.agreement_status !== "signed" ||
        merchant.merchant_status !== "active" ||
        !priceChecked || now - priceChecked > FRESHNESS_MS ||
        !availabilityChecked || now - availabilityChecked > FRESHNESS_MS ||
        !listingValidUntil || listingValidUntil <= now ||
        availabilityFrom > now || availabilityUntil <= now) {
      throw new ValidationError("This merchant product or collection location needs a fresh availability confirmation before checkout.");
    }
    subtotal = BigInt(String(listing.retail_price_minor));
    if (subtotal <= 0n || subtotal > 9_223_372_036_854_775_807n) {
      throw new ValidationError("The merchant listing price is outside the permitted range.");
    }
    const storeLabel = [store.store_name, store.address_line_1, store.address_line_2, city.name].filter(Boolean).join(", ");
    lines = [{
      code: "merchant-product",
      amount_minor: subtotal.toString(),
      currency_code: "NGN",
      description: `${String(product.product_name).slice(0, 100)} — collect at ${storeLabel.slice(0, 120)}`,
    }];
  } else {
    // Never quote a provider service using a guessed amount. The provider
    // catalogue and tariff adapter must supply a live, verifiable price.
    return jsonResponse({
      success: false,
      code: "SERVICE_CATALOGUE_NOT_READY",
      message: "This electronic service cannot be quoted until its approved service catalogue and live tariff are available.",
      requestId: context.requestId,
    }, { status: 409, requestId: context.requestId });
  }

  const now = Date.now();
  const quote: DigitalGiftServerQuote = {
    quote_id: quoteId(),
    composition_version: 1,
    route: route.route,
    currency_code: "NGN",
    subtotal_minor: subtotal.toString(),
    fees_minor: "0",
    total_minor: subtotal.toString(),
    lines,
    expires_at: new Date(now + QUOTE_TTL_MS).toISOString(),
  };
  assertValidDigitalGiftQuote(quote, now);
  const insert = await service.from("digital_gift_composition_quotes").insert({
    user_id: user.id,
    composition_version: 1,
    route: route.route,
    composition,
    quote_snapshot: quote,
    subtotal_minor: quote.subtotal_minor,
    fees_minor: quote.fees_minor,
    total_minor: quote.total_minor,
    currency_code: quote.currency_code,
    expires_at: quote.expires_at,
  }).select("id").single();
  if (insert.error || !insert.data) throw new Error("The quote could not be securely saved.");
  return jsonResponse({
    success: true,
    message: "Your digital gift quote is ready. It expires in ten minutes and must be revalidated before payment.",
    data: quote,
    requestId: context.requestId,
  }, { status: 200, requestId: context.requestId });
}, { functionName: "quote-digital-gift-composition", allowedMethods: ["POST"] });

Deno.serve(handler);
