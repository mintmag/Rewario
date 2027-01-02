
/**
 * Customer-safe catalogue of finished digital gift-card designs.
 * Only published, active, available designs with real preview artwork are exposed.
 * Private Storage paths and renderer internals never leave this endpoint.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { badRequestResponse, serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "gift-card-catalogue", limit: 60, windowSeconds: 900 };
const SIGNED_URL_TTL_SECONDS = 600;
const PAGE_SIZE = 24;
const MAX_OFFSET = 10000;

type CategoryRow = {
  id: string;
  category_code: string;
  category_name: string;
  category_description: string | null;
  display_order: number;
};
type DesignRow = {
  id: string;
  design_code: string;
  design_name: string;
  design_description: string | null;
  design_version: number;
  aspect_ratio: string;
  is_featured: boolean;
  display_order: number;
  preview_bucket: string;
  preview_storage_path: string;
  category: CategoryRow | CategoryRow[] | null;
};

function firstRelation<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}
function safeSearch(value: string | null): string {
  if (!value) return "";
  return value.trim().replace(/[^a-zA-Z0-9 -]/g, " ").replace(/\s+/g, " ").slice(0, 80);
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const params = new URL(request.url).searchParams;
  const search = safeSearch(params.get("q"));
  const categoryCode = (params.get("category") ?? "").trim().toLowerCase();
  const offsetText = params.get("offset") ?? "0";
  if (categoryCode && !/^[a-z0-9-]{1,80}$/.test(categoryCode)) {
    return badRequestResponse("The selected card category is invalid.", { requestId: context.requestId });
  }
  if (!/^\d{1,5}$/.test(offsetText) || Number(offsetText) > MAX_OFFSET) {
    return badRequestResponse("The requested catalogue page is invalid.", { requestId: context.requestId });
  }
  const offset = Number(offsetText);
  const now = new Date().toISOString();

  const categoryResult = await service.from("gift_design_categories")
    .select("id,category_code,category_name,category_description,display_order")
    .eq("is_active", true)
    .order("display_order", { ascending: true })
    .limit(100);
  if (categoryResult.error || !categoryResult.data) {
    return serviceUnavailableResponse("The card collection is temporarily unavailable. Please try again.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }
  const categories = categoryResult.data as CategoryRow[];
  const selectedCategory = categoryCode
    ? categories.find((category) => category.category_code === categoryCode)
    : null;
  if (categoryCode && !selectedCategory) {
    return successResponse({
      currency: "NGN", categories, designs: [],
      page: { offset, limit: PAGE_SIZE, has_more: false },
      signed_url_ttl_seconds: SIGNED_URL_TTL_SECONDS,
    }, "No published card designs were found in that category.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  let query = service.from("gift_card_designs")
    .select("id,design_code,design_name,design_description,design_version,aspect_ratio,is_featured,display_order,preview_bucket,preview_storage_path,category:gift_design_categories!inner(id,category_code,category_name,category_description,display_order,is_active)")
    .contains("supported_contexts", ["digital_gift"])
    .eq("is_active", true)
    .eq("publication_status", "published")
    .eq("is_premium", false)
    .eq("category.is_active", true)
    .not("preview_bucket", "is", null)
    .not("preview_storage_path", "is", null)
    .or(`available_from.is.null,available_from.lte.${now}`)
    .or(`available_until.is.null,available_until.gt.${now}`)
    .order("is_featured", { ascending: false })
    .order("display_order", { ascending: true })
    .range(offset, offset + PAGE_SIZE);
  if (search) {
    query = query.or(`design_name.ilike.%${search}%,design_description.ilike.%${search}%,design_code.ilike.%${search}%`);
  }
  if (selectedCategory) query = query.eq("category_id", selectedCategory.id);

  const result = await query;
  if (result.error || !result.data) {
    return serviceUnavailableResponse("The card collection could not be loaded. Please try again.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  const rows = result.data as unknown as DesignRow[];
  const hasMore = rows.length > PAGE_SIZE;
  const designs = [];
  for (const row of rows.slice(0, PAGE_SIZE)) {
    const category = firstRelation(row.category);
    if (!category || !row.preview_bucket || !row.preview_storage_path) continue;
    const signed = await service.storage.from(row.preview_bucket)
      .createSignedUrl(row.preview_storage_path, SIGNED_URL_TTL_SECONDS);
    if (signed.error || !signed.data?.signedUrl) continue;
    designs.push({
      id: row.id, code: row.design_code, name: row.design_name,
      description: row.design_description, version: row.design_version,
      aspect_ratio: row.aspect_ratio, featured: row.is_featured,
      display_order: row.display_order,
      category: { code: category.category_code, name: category.category_name },
      preview_url: signed.data.signedUrl,
      preview_expires_in_seconds: SIGNED_URL_TTL_SECONDS,
    });
  }

  return successResponse({
    currency: "NGN", catalogue_version: "gift-card-catalogue-v1",
    categories, designs,
    page: { offset, limit: PAGE_SIZE, has_more: hasMore },
    signed_url_ttl_seconds: SIGNED_URL_TTL_SECONDS,
  }, "Rewario card collection loaded.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "list-gift-card-catalogue", allowedMethods: ["GET"] });

Deno.serve(handler);
