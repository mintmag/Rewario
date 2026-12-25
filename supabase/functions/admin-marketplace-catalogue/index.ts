/**
 * Read-only Rewario marketplace catalogue administration queue.
 * Product edits, publication and supplier operations use separate audited
 * actions; this endpoint intentionally exposes no procurement pricing.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const LIMIT_POLICY: RateLimitPolicy = { name: "admin-marketplace-catalogue-read", limit: 60, windowSeconds: 900 };
const STATUSES = new Set(["all", "draft", "under_review", "published", "rejected", "suspended", "archived"]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();

  await requirePermission(user.id, "manage_marketplace", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({
    policy: LIMIT_POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const params = new URL(request.url).searchParams;
  const rawLimit = params.get("limit") ?? "25";
  const rawOffset = params.get("offset") ?? "0";
  const status = params.get("status") ?? "all";
  const limit = Number(rawLimit);
  const offset = Number(rawOffset);
  if (!/^\d{1,2}$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      !/^\d{1,6}$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000 ||
      !STATUSES.has(status)) {
    return badRequestResponse("The requested marketplace filter or page is invalid.", { requestId: context.requestId });
  }

  const [categoryResult, productResult] = await Promise.all([
    service.from("marketplace_categories")
      .select("id,category_slug,category_name,is_active,display_order")
      .order("display_order", { ascending: true }).limit(200),
    (async () => {
      let query = service.from("marketplace_products")
        .select("id,product_name,product_slug,product_type,product_status,created_at,published_at,updated_at,category:marketplace_categories(category_name)", { count: "exact" })
        .order("updated_at", { ascending: false })
        .range(offset, offset + limit - 1);
      if (status !== "all") query = query.eq("product_status", status);
      return await query;
    })(),
  ]);
  if (categoryResult.error || productResult.error) {
    throw new Error("The marketplace administration queue could not be loaded.");
  }

  const items = (productResult.data ?? []).map((row) => {
    const categoryValue = row.category as { category_name: string } | { category_name: string }[] | null;
    const category = Array.isArray(categoryValue) ? categoryValue[0] ?? null : categoryValue;
    return {
      id: row.id,
      name: row.product_name,
      slug: row.product_slug,
      type: row.product_type,
      status: row.product_status,
      category: category?.category_name ?? "Uncategorised",
      created_at: row.created_at,
      published_at: row.published_at,
      updated_at: row.updated_at,
    };
  });

  return successResponse({
    categories: categoryResult.data ?? [],
    items,
    page: { limit, offset, total: productResult.count ?? 0, has_more: offset + items.length < (productResult.count ?? 0) },
    filters: { status },
    capabilities: { catalogue_edits: false, publication_actions: false, supplier_management: false },
  }, "Marketplace catalogue administration queue loaded.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "admin-marketplace-catalogue", allowedMethods: ["GET"] });

Deno.serve(handler);
