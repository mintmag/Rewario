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
  id: string; product_reference: string; category_id: string; product_name: string;
  product_slug: string; brand_name: string | null; short_description: string | null;
  full_description: string | null; product_type: string; condition_type: string;
  product_unit: string; is_gift_eligible: boolean; requires_delivery: boolean;
  warranty_information: string | null; specifications: Record<string, unknown>;
  category: CategoryRow | CategoryRow[] | null;
};
type MediaRow = { id: string; product_id: string; storage_bucket: string; storage_path: string; mime_type: string; alt_text: string | null; display_order: number; is_primary: boolean };
type AvailabilityRow = { product_id: string; country_code: string; state_code: string | null; city_code: string | null; availability_status: string; delivery_supported: boolean; collection_supported: boolean; minimum_delivery_days: number | null; maximum_delivery_days: number | null };

function relationOne<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}
function safeSearch(value: string | null): string {
  if (!value) return "";
  return value.trim().replace(/[^a-zA-Z0-9 '\-]/g, " ").replace(/\s+/g, " ").slice(0, 80);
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
    .select("id,product_reference,category_id,product_name,product_slug,brand_name,short_description,full_description,product_type,condition_type,product_unit,is_gift_eligible,requires_delivery,warranty_information,specifications,category:marketplace_categories!inner(id,category_slug,category_name,description,icon_name,display_order,is_active)")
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
  let availabilityRows: AvailabilityRow[] = [];
  if (ids.length) {
    const [mediaResult, availabilityResult] = await Promise.all([
      service.from("marketplace_product_media")
        .select("id,product_id,storage_bucket,storage_path,mime_type,alt_text,display_order,is_primary")
        .in("product_id", ids).eq("is_published", true).eq("media_type", "image")
        .order("is_primary", { ascending: false }).order("display_order", { ascending: true }),
      service.from("marketplace_product_availability")
        .select("product_id,country_code,state_code,city_code,availability_status,delivery_supported,collection_supported,minimum_delivery_days,maximum_delivery_days")
        .in("product_id", ids).eq("country_code", "NG").eq("is_active", true),
    ]);
    if (mediaResult.error || availabilityResult.error) {
      return serviceUnavailableResponse("Product details could not be loaded. Please try again.", {
        requestId: context.requestId, cacheControl: "no-store",
      });
    }
    mediaRows = (mediaResult.data ?? []) as MediaRow[];
    availabilityRows = (availabilityResult.data ?? []) as AvailabilityRow[];
  }

  const products = [];
  for (const row of pageRows) {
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
    const availability = availabilityRows.filter((item) => item.product_id === row.id).map((item) => ({
      country: item.country_code, state: item.state_code, city: item.city_code,
      status: item.availability_status, delivery_supported: item.delivery_supported,
      collection_supported: item.collection_supported, minimum_delivery_days: item.minimum_delivery_days,
      maximum_delivery_days: item.maximum_delivery_days,
    }));
    products.push({
      id: row.id, reference: row.product_reference, name: row.product_name, slug: row.product_slug,
      brand: row.brand_name, short_description: row.short_description, description: row.full_description,
      type: row.product_type, condition: row.condition_type, unit: row.product_unit,
      gift_eligible: row.is_gift_eligible, delivery_required: row.requires_delivery,
      warranty: row.warranty_information, specifications: row.specifications,
      category: category ? { slug: category.category_slug, name: category.category_name } : null,
      images: media, availability,
      availability_summary: availability.length ? "location_dependent" : "confirm_at_checkout",
    });
  }

  return successResponse({
    currency: "NGN",
    catalogue_version: "marketplace-catalogue-v1",
    categories: categories.map((item) => ({ slug: item.category_slug, name: item.category_name,
      description: item.description, icon: item.icon_name })),
    products,
    page: { offset, limit: MAX_PAGE_SIZE, has_more: hasMore },
    availability_note: "Stock and fulfilment availability must be reconfirmed for the recipient's delivery location before an order is accepted.",
  }, "Marketplace collection loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "list-marketplace-catalogue", allowedMethods: ["GET"] });

Deno.serve(handler);
