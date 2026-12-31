import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { successResponse, serviceUnavailableResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "digital-card-catalogue", limit: 60, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const now = new Date().toISOString();
  const result = await service.from("gift_card_designs")
    .select("id,design_code,design_name,design_description,design_version,aspect_ratio,is_featured,display_order,layout_config,theme_config,typography_config,decoration_config,category:gift_design_categories(category_code,category_name)")
    .contains("supported_contexts", ["digital_gift"])
    .eq("is_active", true)
    .eq("publication_status", "published")
    .or(`available_from.is.null,available_from.lte.${now}`)
    .or(`available_until.is.null,available_until.gt.${now}`)
    .order("display_order", { ascending: true })
    .limit(400);

  if (result.error || !result.data) {
    return serviceUnavailableResponse(
      "The Rewario card collection could not be loaded just now. Please try again.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  }

  const designs = result.data.map((row: any) => {
    const category = Array.isArray(row.category) ? row.category[0] : row.category;
    return {
      id: row.id,
      code: row.design_code,
      name: row.design_name,
      description: row.design_description,
      version: row.design_version,
      aspect_ratio: row.aspect_ratio,
      featured: row.is_featured === true,
      display_order: row.display_order,
      category: category ? { code: category.category_code, name: category.category_name } : null,
      layout: row.layout_config,
      theme: row.theme_config,
      typography: row.typography_config,
      decoration: row.decoration_config,
    };
  });

  return successResponse({
    currency: "NGN",
    catalogue_version: "digital-gift-card-catalogue-v1",
    design_count: designs.length,
    designs,
  }, "Rewario digital card collection loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "list-digital-card-catalogue", allowedMethods: ["GET"] });

Deno.serve(handler);
