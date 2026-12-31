/**
 * Rewario customer-safe marketplace catalogue.
 * Supplier identities, supplier offers, procurement prices, internal SKUs
 * and private operational metadata are intentionally never selected.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "marketplace-catalogue", limit: 90, windowSeconds: 900 };
const SIGNED_URL_TTL_SECONDS = 600;
const MAX_PAGE_SIZE = 24;

type CategoryRow = { id: string; category_slug: string; category_name: string; description: string | null; icon_name: string | null; display_order: number };
type ProductRow = {
  id: string; category_id: string; product_name: string;
  product_slug: string; brand_name: string | null; short_description: string | null;
  full_description: string | null; product_type: string; condition_type: string;
  product_unit: string; is_gift_eligible: boolean; requires_delivery: boolean;
  warranty_information: string | null;
  category: CategoryRow | CategoryRow[] | null;
};
type MediaRow = { id: string; product_id: string; storage_bucket: string; storage_path: string; mime_type: string; alt_text: string | null; display_order: number; is_primary: boolean };
type ListingRow = { id: string; product_id: string; store_id: string; retail_price_minor: number | string; currency_code: string; availability_status: string; fulfilment_modes: string[]; gift_order_supported: boolean; listing_status: string; price_checked_at: string | null; availability_checked_at: string | null; valid_until: string | null };
type StoreRow = { id: string; merchant_id: string; city_id: string; store_status: string };
type MerchantRow = { id: string; merchant_status: string; verification_status: string; agreement_status: string };
type CityRow = { id: string; slug: string; is_active: boolean };


function relationOne<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}
function safeSearch(value: string | null): string {
  if (!value) return "";
  return value.trim().replace(/[^a-zA-Z0-9 -]/g, " ").replace(/\s+/g, " ").slice(0, 80);
}

const handler = createEdgeHandler(async (request, context) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const params = new URL(request.url).searchParams;
  const search = safeSearch(params.get("q"));
  const categorySlug = (params.get("category") ?? "").trim().toLowerCase();
  if (categorySlug && !/^[a-z0-9-]{1,100}$/.test(categorySlug)) {
    return new Response(JSON.stringify({ success: false, message: "Invalid category filter." }), {
      status: 400, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const offsetRaw = params.get("offset") ?? "0";
  if (!/^\d{1,6}$/.test(offsetRaw) || Number(offsetRaw) > 10000) {
    return new Response(JSON.stringify({ success: false, message: "Invalid catalogue page." }), {
      status: 400, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const offset = Number(offsetRaw);

  const categoryResult = await service.from("marketplace_categories")
    .select("id,category_slug,category_name,description,icon_name,display_order")
    .eq("is_active", true).order("display_order", { ascending: true }).limit(100);
  if (categoryResult.error || !categoryResult.data) {
    return serviceUnavailableResponse("The marketplace is temporarily unavailable. Please try again.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }
  const categories = categoryResult.data as CategoryRow[];
  const selectedCategory = categorySlug ? categories.find((item) => item.category_slug === categorySlug) : null;
  if (categorySlug && !selectedCategory) {
    return successResponse({ currency: "NGN", categories, products: [], page: { offset, limit: MAX_PAGE_SIZE, has_more: false } },
      "No products were found in this category.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  let productQuery = service.from("marketplace_products")
    .select("id,category_id,product_name,product_slug,brand_name,short_description,full_description,product_type,condition_type,product_unit,is_gift_eligible,requires_delivery,warranty_information,category:marketplace_categories!inner(id,category_slug,category_name,description,icon_name,display_order,is_active)")
    .eq("product_status", "published")
    .eq("is_marketplace_eligible", true)
    .eq("category.is_active", true)
    .order("published_at", { ascending: false })
    .range(offset, offset + MAX_PAGE_SIZE);
  if (search) productQuery = productQuery.or(`product_name.ilike.%${search}%,brand_name.ilike.%${search}%,short_description.ilike.%${search}%`);
  if (selectedCategory) productQuery = productQuery.eq("category_id", selectedCategory.id);

  const productResult = await productQuery;
  if (productResult.error || !productResult.data) {
    return serviceUnavailableResponse("The product collection could not be loaded. Please try again.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  const rows = productResult.data as unknown as ProductRow[];
  const hasMore = rows.length > MAX_PAGE_SIZE;
  const pageRows = rows.slice(0, MAX_PAGE_SIZE);
  const ids = pageRows.map((row) => row.id);
  let mediaRows: MediaRow[] = [];
  let eligibleRows: ProductRow[] = [];
  const coverageByProduct = new Map<string, Array<{ country: string; state: string | null; city: string; status: string; delivery_supported: boolean; collection_supported: boolean; minimum_delivery_days: number | null; maximum_delivery_days: number | null }>>();
  if (ids.length) {
    // A global catalogue product is not enough to promise a recipient a
    // collection option. Require a real, approved merchant listing and a
    // current collection-availability record for at least one active store.
    const listingResult = await service.from("marketplace_merchant_product_listings")
      .select("id,product_id,store_id,retail_price_minor,currency_code,availability_status,fulfilment_modes,gift_order_supported,listing_status,price_checked_at,availability_checked_at,valid_until")
      .in("product_id", ids).eq("listing_status", "published")
      .eq("availability_status", "available").eq("currency_code", "NGN")
      .eq("gift_order_supported", true).contains("fulfilment_modes", ["collection"]).limit(1000);
    if (listingResult.error) {
      return serviceUnavailableResponse("Partner collection availability could not be verified.", {
        requestId: context.requestId, cacheControl: "no-store",
      });
    }
    const listings = (listingResult.data ?? []) as ListingRow[];
    const storeIds = [...new Set(listings.map((item) => item.store_id))];
    const storeResult = storeIds.length
      ? await service.from("marketplace_merchant_stores").select("id,merchant_id,city_id,store_status")
          .in("id", storeIds).eq("store_status", "active")
      : { data: [], error: null };
    const stores = (storeResult.data ?? []) as StoreRow[];
    const merchantIds = [...new Set(stores.map((item) => item.merchant_id))];
    const merchantResult = merchantIds.length
      ? await service.from("marketplace_merchants").select("id,merchant_status,verification_status,agreement_status")
          .in("id", merchantIds).eq("merchant_status", "active")
          .eq("verification_status", "verified").eq("agreement_status", "signed")
      : { data: [], error: null };
    const merchants = (merchantResult.data ?? []) as MerchantRow[];
    const cityIds = [...new Set(stores.map((item) => item.city_id))];
    const cityResult = cityIds.length
      ? await service.from("cities").select("id,slug,is_active").in("id", cityIds).eq("is_active", true)
      : { data: [], error: null };
    const cities = (cityResult.data ?? []) as CityRow[];
    const mediaResult = await service.from("marketplace_product_media")
      .select("id,product_id,storage_bucket,storage_path,mime_type,alt_text,display_order,is_primary")
      .in("product_id", ids).eq("is_published", true).eq("media_type", "image")
      .order("is_primary", { ascending: false }).order("display_order", { ascending: true });
    if (storeResult.error || merchantResult.error || cityResult.error || mediaResult.error) {
      return serviceUnavailableResponse("Product details and partner listings could not be loaded.", {
        requestId: context.requestId, cacheControl: "no-store",
      });
    }
    mediaRows = (mediaResult.data ?? []) as MediaRow[];
    const approvedMerchantIds = new Set(merchants.map((item) => item.id));
    const cityById = new Map(cities.map((item) => [item.id, item]));
    const activeStores = new Map(stores.filter((item) => approvedMerchantIds.has(item.merchant_id))
      .map((item) => [item.id, item]));
    const now = Date.now();
    const freshnessCutoff = now - 24 * 60 * 60 * 1000;
    for (const listing of listings) {
      const store = activeStores.get(listing.store_id);
      const city = store ? cityById.get(store.city_id) : null;
      const priceChecked = listing.price_checked_at ? Date.parse(listing.price_checked_at) : 0;
      const availabilityChecked = listing.availability_checked_at ? Date.parse(listing.availability_checked_at) : 0;
      const validUntil = listing.valid_until ? Date.parse(listing.valid_until) : 0;
      if (!store || !city || listing.availability_status !== "available" ||
          listing.currency_code.trim() !== "NGN" || listing.gift_order_supported !== true ||
          !listing.fulfilment_modes.includes("collection") ||
          priceChecked < freshnessCutoff || availabilityChecked < freshnessCutoff || validUntil <= now) continue;
      const coverage = coverageByProduct.get(listing.product_id) ?? [];
      if (!coverage.some((item) => item.city === city.slug)) {
        coverage.push({
          country: "NG", state: null, city: city.slug, status: "available",
          delivery_supported: listing.fulfilment_modes.includes("delivery"),
          collection_supported: true, minimum_delivery_days: null, maximum_delivery_days: null,
        });
      }
      coverageByProduct.set(listing.product_id, coverage);
    }
    eligibleRows = pageRows.filter((row) => row.is_gift_eligible &&
      (coverageByProduct.get(row.id)?.length ?? 0) > 0);
  }

  const products = [];
  for (const row of eligibleRows) {
    const category = relationOne(row.category);
    const media = [];
    for (const asset of mediaRows.filter((item) => item.product_id === row.id).slice(0, 5)) {
      const signed = await service.storage.from(asset.storage_bucket)
        .createSignedUrl(asset.storage_path, SIGNED_URL_TTL_SECONDS);
      if (!signed.error && signed.data?.signedUrl) {
        media.push({ url: signed.data.signedUrl, alt: asset.alt_text ?? row.product_name,
          mime_type: asset.mime_type, primary: asset.is_primary, expires_in_seconds: SIGNED_URL_TTL_SECONDS });
      }
    }
    const availability = coverageByProduct.get(row.id) ?? [];
    products.push({
      id: row.id, name: row.product_name, slug: row.product_slug,
      brand: row.brand_name, short_description: row.short_description, description: row.full_description,
      type: row.product_type, condition: row.condition_type, unit: row.product_unit,
      gift_eligible: row.is_gift_eligible, delivery_required: row.requires_delivery,
      warranty: row.warranty_information,
      category: category ? { slug: category.category_slug, name: category.category_name } : null,
      images: media, availability,
      availability_summary: "location_dependent",
    });
  }

  return successResponse({
    currency: "NGN",
    catalogue_version: "marketplace-catalogue-v1",
    categories: categories.map((item) => ({ slug: item.category_slug, name: item.category_name,
      description: item.description, icon: item.icon_name })),
    products,
    page: { offset, limit: MAX_PAGE_SIZE, has_more: hasMore },
    partner_coverage_available: products.length > 0,
    empty_state_code: products.length === 0 && !hasMore && !search && !categorySlug && offset === 0
      ? "NO_APPROVED_COLLECTION_OPTIONS" : null,
    availability_note: "Only products with an approved merchant, an active collection store and a recently confirmed merchant listing are displayed. The recipient's selected city and the listing are revalidated before checkout.",
  }, "Marketplace collection loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "list-marketplace-catalogue", allowedMethods: ["GET"] });

Deno.serve(handler);
