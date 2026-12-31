/** Customer-safe product availability at verified Rewario merchant stores. Only fresh, confirmed retail checks are returned. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { badRequestResponse, serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "marketplace-product-stores", limit: 60, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATE_CODE = /^NG-[A-Z]{2}$/;

const handler = createEdgeHandler(async (request, context) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: POLICY, identifier: getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });
  const params = new URL(request.url).searchParams;
  const productId = params.get("product_id") ?? "";
  const stateCode = (params.get("state_code") ?? "").trim().toUpperCase();
  const cityId = (params.get("city_id") ?? "").trim();
  if (!UUID.test(productId) || (stateCode && !STATE_CODE.test(stateCode)) || (cityId && !UUID.test(cityId)) || (cityId && !stateCode)) {
    return badRequestResponse("Choose a valid product and Nigerian state/city.", { requestId: context.requestId });
  }

  const productResult = await service.from("marketplace_products")
    .select("id,product_name,product_status,is_marketplace_eligible,is_gift_eligible")
    .eq("id", productId).eq("product_status", "published").eq("is_marketplace_eligible", true).maybeSingle();
  if (productResult.error) throw new Error("Product availability could not be checked.");
  const product = productResult.data;
  if (!product) return badRequestResponse("This product is not currently available in the Rewario Marketplace.", { requestId: context.requestId });

  const countryResult = await service.from("countries").select("id,iso2,name")
    .eq("iso2", "NG").eq("is_active", true).maybeSingle();
  if (countryResult.error || !countryResult.data) throw new Error("Location options could not be loaded.");
  const stateResult = await service.from("states").select("id,code,name")
    .eq("country_id", countryResult.data.id).eq("is_active", true).order("name", { ascending: true });
  if (stateResult.error) throw new Error("Location options could not be loaded.");
  const states = stateResult.data ?? [];
  let cities: { id: string; name: string; slug: string }[] = [];
  let stores: { id: string; merchant_id: string; store_name: string; address_line_1: string; address_line_2: string | null; city_id: string; postal_code: string | null; public_phone: string | null }[] = [];
  if (stateCode) {
    const selectedState = states.find((row) => row.code === stateCode);
    if (!selectedState) return badRequestResponse("The selected state is not available.", { requestId: context.requestId });
    const cityQuery = service.from("cities").select("id,name,slug").eq("state_id", selectedState.id).eq("is_active", true).order("name", { ascending: true });
    const cityResult = await cityQuery;
    if (cityResult.error) throw new Error("City options could not be loaded.");
    cities = cityResult.data ?? [];
    if (cityId && !cities.some((city) => city.id === cityId)) {
      return badRequestResponse("The selected city does not belong to the selected state.", { requestId: context.requestId });
    }
    if (cityId) {
      const storeResult = await service.from("marketplace_merchant_stores")
        .select("id,merchant_id,store_name,address_line_1,address_line_2,city_id,postal_code,public_phone")
        .eq("city_id", cityId).eq("store_status", "active").limit(300);
      if (storeResult.error) throw new Error("Merchant store availability could not be loaded.");
      stores = storeResult.data ?? [];
    } else {
      const cityIds = cities.map((city) => city.id);
      if (cityIds.length) {
        const storeResult = await service.from("marketplace_merchant_stores")
          .select("id,merchant_id,store_name,address_line_1,address_line_2,city_id,postal_code,public_phone")
          .in("city_id", cityIds).eq("store_status", "active").limit(500);
        if (storeResult.error) throw new Error("Merchant store availability could not be loaded.");
        stores = storeResult.data ?? [];
      }
    }
  }

  const merchantIds = [...new Set(stores.map((store) => store.merchant_id))];
  const storeIds = stores.map((store) => store.id);
  let merchants: { id: string; public_display_name: string; public_description: string | null; public_website_url: string | null }[] = [];
  let listings: { id: string; store_id: string; retail_price_minor: number; currency_code: string; availability_status: string; fulfilment_modes: string[]; gift_order_supported: boolean; price_checked_at: string | null; availability_checked_at: string | null; valid_until: string | null }[] = [];
  let cityAvailability: { city_code: string | null; available_from: string | null; available_until: string | null }[] = [];
  if (merchantIds.length && storeIds.length) {
    const selectedCity = cities.find((city) => city.id === cityId);
    const [merchantResult, listingResult, availabilityResult] = await Promise.all([
      service.from("marketplace_merchants").select("id,public_display_name,public_description,public_website_url")
        .in("id", merchantIds).eq("merchant_status", "active").eq("verification_status", "verified").eq("agreement_status", "signed"),
      service.from("marketplace_merchant_product_listings")
        .select("id,store_id,retail_price_minor,currency_code,availability_status,fulfilment_modes,gift_order_supported,price_checked_at,availability_checked_at,valid_until")
        .eq("product_id", productId).in("store_id", storeIds).eq("currency_code", "NGN")
        .eq("listing_status", "published").eq("availability_status", "available")
        .eq("gift_order_supported", true).contains("fulfilment_modes", ["collection"]).limit(500),
      selectedCity ? service.from("marketplace_product_availability")
        .select("city_code,available_from,available_until")
        .eq("product_id", productId).eq("country_code", "NG").eq("city_code", selectedCity.slug)
        .eq("availability_status", "available").eq("collection_supported", true)
        .eq("gift_order_supported", true).eq("is_active", true)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (merchantResult.error || listingResult.error || availabilityResult.error) throw new Error("Merchant listings could not be loaded.");
    merchants = merchantResult.data ?? [];
    listings = (listingResult.data ?? []).filter((listing) => !listing.valid_until || Date.parse(listing.valid_until) > Date.now());
    cityAvailability = availabilityResult.data ?? [];
  }
  const allowedMerchants = new Map(merchants.map((merchant) => [merchant.id, merchant]));
  const storeById = new Map(stores.map((store) => [store.id, store]));
  const cityById = new Map(cities.map((city) => [city.id, city]));
  const results = listings.flatMap((listing) => {
    const store = storeById.get(listing.store_id);
    const merchant = store ? allowedMerchants.get(store.merchant_id) : null;
    const city = store ? cityById.get(store.city_id) : null;
    if (!store || !merchant || !city) return [];
    return [{
      listing_id: listing.id,
      merchant: { name: merchant.public_display_name, description: merchant.public_description, website: merchant.public_website_url },
      store: { name: store.store_name, address_line_1: store.address_line_1, address_line_2: store.address_line_2, city: city.name, state: states.find((item) => item.code === stateCode)?.name ?? "", postal_code: store.postal_code, public_phone: store.public_phone },
      price: { amount_minor: String(listing.retail_price_minor), currency_code: listing.currency_code },
      availability: listing.availability_status,
      fulfilment_modes: listing.fulfilment_modes,
      gift_order_supported: listing.gift_order_supported && product.is_gift_eligible,
      price_checked_at: listing.price_checked_at,
      availability_checked_at: listing.availability_checked_at,
      valid_until: listing.valid_until,
    }];
  }).filter((item) => {
    const priceChecked = item.price_checked_at ? Date.parse(item.price_checked_at) : 0;
    const availabilityChecked = item.availability_checked_at ? Date.parse(item.availability_checked_at) : 0;
    const freshnessCutoff = Date.now() - 24 * 60 * 60 * 1000;
    const now = Date.now();
    const locationAvailable = cityAvailability.some((availability) =>
      availability.city_code === cityById.get(storeById.get(item.store.id)?.city_id ?? "")?.slug &&
      (!availability.available_from || Date.parse(availability.available_from) <= now) &&
      (!availability.available_until || Date.parse(availability.available_until) > now));
    return priceChecked >= freshnessCutoff && availabilityChecked >= freshnessCutoff && locationAvailable;
  }).sort((a, b) => {
    const left = BigInt(a.price.amount_minor);
    const right = BigInt(b.price.amount_minor);
    return left < right ? -1 : left > right ? 1 : 0;
  });

  return successResponse({
    product: { id: product.id, name: product.product_name },
    locations: { states, cities },
    selected_location: { state_code: stateCode || null, city_id: cityId || null },
    stores: results,
    availability_note: "Listings and prices are indicative until Rewario confirms current stock, final price and fulfilment for the recipient's address. No order or reservation is created by this lookup.",
  }, "Merchant store availability loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "list-marketplace-product-stores", allowedMethods: ["GET"] });

Deno.serve(handler);
