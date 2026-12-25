import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "surprise-product-addons", limit: 45, windowSeconds: 900 };
const STOCK_FRESHNESS_MS = 24 * 60 * 60 * 1000;
const clean = (value: string | null) => (value ?? "").trim().replace(/\s+/g, " ").slice(0, 100);

type AvailabilityRow = {
  product_id: string;
  offer_id: string | null;
  availability_status: string;
  minimum_delivery_days: number | null;
  maximum_delivery_days: number | null;
  available_from: string | null;
  available_until: string | null;
};

type OfferRow = {
  id: string;
  product_id: string;
  supplier_id: string;
  recommended_retail_price_minor: number | string;
  minimum_order_quantity: number;
  available_quantity: number | null;
  stock_status: string;
  lead_time_days: number | null;
  last_stock_update_at: string | null;
  valid_from: string | null;
  valid_until: string | null;
};

function isWithinWindow(fromValue: string | null, untilValue: string | null, now: number): boolean {
  const from = fromValue ? Date.parse(fromValue) : Number.NEGATIVE_INFINITY;
  const until = untilValue ? Date.parse(untilValue) : Number.POSITIVE_INFINITY;
  return Number.isFinite(from) && Number.isFinite(until) && from <= now && until > now;
}

const handler = createEdgeHandler(async (request, context) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: RATE_LIMIT, identifier: getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });
  const params = new URL(request.url).searchParams;
  const stateName = clean(params.get("state")), cityName = clean(params.get("city"));
  if (!stateName || !cityName) return new Response(JSON.stringify({ success: false, message: "Enter the recipient's state and city to check delivery availability." }), { status: 400, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

  const { data: country, error: countryError } = await service.from("countries").select("id").eq("iso2", "NG").eq("is_active", true).maybeSingle();
  if (countryError || !country) return serviceUnavailableResponse("Delivery locations are temporarily unavailable.", { requestId: context.requestId, cacheControl: "no-store" });
  const { data: state, error: stateError } = await service.from("states").select("id,code,name").eq("country_id", country.id).eq("is_active", true).ilike("name", stateName).maybeSingle();
  if (stateError) return serviceUnavailableResponse("Delivery locations are temporarily unavailable.", { requestId: context.requestId, cacheControl: "no-store" });
  if (!state) return successResponse({ currency: "NGN", state: stateName, city: cityName, products: [] }, "No delivery-confirmed product add-ons are available for this location.", { requestId: context.requestId, cacheControl: "no-store" });
  const { data: city, error: cityError } = await service.from("cities").select("id,slug,name").eq("state_id", state.id).eq("is_active", true).ilike("name", cityName).maybeSingle();
  if (cityError) return serviceUnavailableResponse("Delivery locations are temporarily unavailable.", { requestId: context.requestId, cacheControl: "no-store" });
  if (!city) return successResponse({ currency: "NGN", state: state.name, city: cityName, products: [] }, "No delivery-confirmed product add-ons are available for this location.", { requestId: context.requestId, cacheControl: "no-store" });

  const { data: availability, error: availabilityError } = await service.from("marketplace_product_availability")
    .select("product_id,offer_id,availability_status,minimum_delivery_days,maximum_delivery_days,available_from,available_until")
    .eq("country_code", "NG").eq("state_code", state.code).eq("city_code", city.slug)
    .eq("is_active", true).eq("delivery_supported", true).eq("gift_order_supported", true).in("availability_status", ["available", "limited"]);
  if (availabilityError) return serviceUnavailableResponse("Product delivery availability could not be checked.", { requestId: context.requestId, cacheControl: "no-store" });
  const now = Date.now();
  const activeAvailability = (availability ?? []).filter((row: AvailabilityRow) => isWithinWindow(row.available_from, row.available_until, now));
  const locationIds = [...new Set(activeAvailability.map((row: AvailabilityRow) => row.product_id))];
  if (!locationIds.length) return successResponse({ currency: "NGN", state: state.name, city: city.name, products: [] }, "No delivery-confirmed product add-ons are available for this location.", { requestId: context.requestId, cacheControl: "no-store" });

  const { data: products, error: productsError } = await service.from("marketplace_products")
    .select("id,product_name,brand_name,short_description,product_type,requires_delivery,is_gift_eligible,condition_type,product_unit,category:marketplace_categories!inner(category_name,is_active)")
    .in("id", locationIds).eq("product_status", "published").eq("product_type", "physical")
    .eq("requires_delivery", true).eq("is_gift_eligible", true).eq("is_marketplace_eligible", true)
    .eq("category.is_active", true).order("product_name").limit(60);
  if (productsError) return serviceUnavailableResponse("The product collection could not be loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  const productIds = (products ?? []).map((row) => row.id);
  if (!productIds.length) return successResponse({ currency: "NGN", state: state.name, city: city.name, products: [] }, "No orderable product add-ons are available for this location.", { requestId: context.requestId, cacheControl: "no-store" });

  const { data: offers, error: offersError } = await service.from("supplier_product_offers")
    .select("id,product_id,recommended_retail_price_minor,minimum_order_quantity,available_quantity,stock_status,lead_time_days,last_stock_update_at,valid_from,valid_until,supplier_id")
    .in("product_id", productIds).eq("currency_code", "NGN").eq("offer_status", "approved")
    .in("stock_status", ["in_stock", "low_stock"]).gt("recommended_retail_price_minor", 0)
    .gt("available_quantity", 0).not("last_stock_update_at", "is", null).limit(500);
  if (offersError) return serviceUnavailableResponse("Product availability could not be confirmed.", { requestId: context.requestId, cacheControl: "no-store" });
  const offerRows = (offers ?? []) as OfferRow[];
  if (!offerRows.length) return successResponse({ currency: "NGN", state: state.name, city: city.name, products: [] }, "No currently orderable product add-ons are available for this location.", { requestId: context.requestId, cacheControl: "no-store" });
  const { data: reservableStock, error: reservableStockError } = await service.rpc(
    "get_surprise_offer_reservable_stock",
    { p_offer_ids: offerRows.map((row) => row.id) },
  );
  if (reservableStockError) {
    return serviceUnavailableResponse("Current product reservations could not be checked.", { requestId: context.requestId, cacheControl: "no-store" });
  }
  const reservableByOffer = new Map<string, number>(
    (reservableStock ?? []).map((row: { offer_id: string; reservable_quantity: number | string }) => [
      row.offer_id,
      Number(row.reservable_quantity),
    ]),
  );
  const supplierIds = [...new Set(offerRows.map((row) => row.supplier_id))];
  if (!supplierIds.length) return successResponse({ currency: "NGN", state: state.name, city: city.name, products: [] }, "No currently orderable product add-ons are available for this location.", { requestId: context.requestId, cacheControl: "no-store" });
  const { data: suppliers, error: suppliersError } = await service.from("suppliers").select("id")
    .in("id", supplierIds).eq("verification_status", "verified").eq("supplier_status", "active").eq("agreement_status", "signed");
  if (suppliersError) return serviceUnavailableResponse("Product fulfilment eligibility could not be confirmed.", { requestId: context.requestId, cacheControl: "no-store" });
  const trustedSupplierIds = new Set((suppliers ?? []).map((row) => row.id));

  const bestOffer = new Map<string, { offer: OfferRow; price: number; location: AvailabilityRow; reservableQuantity: number }>();
  for (const offer of offerRows) {
    if (!trustedSupplierIds.has(offer.supplier_id) || !offer.last_stock_update_at) continue;
    const stockAt = Date.parse(offer.last_stock_update_at);
    if (!Number.isFinite(stockAt) || now - stockAt > STOCK_FRESHNESS_MS || stockAt > now + 300000) continue;
    if (!isWithinWindow(offer.valid_from, offer.valid_until, now)) continue;
    const price = Number(offer.recommended_retail_price_minor);
    const quantity = reservableByOffer.get(offer.id) ?? 0;
    if (!Number.isSafeInteger(price) || price <= 0 || !Number.isSafeInteger(quantity) || quantity < offer.minimum_order_quantity) continue;
    // A location row tied to a specific supplier offer must never make a
    // different offer appear deliverable in that same location.
    const matchingLocation = activeAvailability.find((row: AvailabilityRow) =>
      row.product_id === offer.product_id && (row.offer_id === null || row.offer_id === offer.id)
    );
    if (!matchingLocation) continue;
    const prior = bestOffer.get(offer.product_id);
    if (!prior || price < prior.price) bestOffer.set(offer.product_id, { offer, price, location: matchingLocation, reservableQuantity: quantity });
  }

  const output = [];
  for (const product of products ?? []) {
    const selected = bestOffer.get(product.id);
    if (!selected) continue;
    const rel = product.category, category = Array.isArray(rel) ? rel[0] : rel;
    const offer = selected.offer, location = selected.location;
    output.push({
      id: product.id, name: product.product_name, brand: product.brand_name,
      description: product.short_description, type: product.product_type,
      condition: product.condition_type, unit: product.product_unit,
      category: category?.category_name ?? null, currency: "NGN",
      unit_price_minor: String(selected.price),
      minimum_quantity: offer.minimum_order_quantity,
      available_quantity: selected.reservableQuantity,
      stock_status: offer.stock_status,
      lead_time_days: offer.lead_time_days,
      stock_confirmed_at: offer.last_stock_update_at,
      delivery: { state: state.name, city: city.name, minimum_days: location.minimum_delivery_days, maximum_days: location.maximum_delivery_days },
    });
  }
  return successResponse({
    currency: "NGN", location: { state: state.name, city: city.name }, products: output,
    catalogue_note: "Prices and stock are indicative until the server revalidates the selected product and prepares the final order quote.",
  }, output.length ? "Delivery-eligible product add-ons loaded." : "No currently orderable product add-ons are available for this location.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "list-surprise-product-addons", allowedMethods: ["GET"] });
Deno.serve(handler);
