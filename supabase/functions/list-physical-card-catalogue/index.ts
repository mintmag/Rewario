/**
 * Customer-safe catalogue for Rewario physical cards.
 *
 * Returns only published physical-surprise designs and explicitly
 * customer-selectable NG/NGN production options. Supplier data,
 * internal metadata and operational cost fields are never returned.
 * Final prices are intentionally omitted until the trusted quote
 * workflow has resolved the full order and delivery destination.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import {
  getRequestIpIdentifier,
  requireRateLimit,
  type RateLimitPolicy,
} from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient as createServiceClient } from "../_shared/supabase.ts";
import { serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = {
  name: "physical-card-catalogue",
  limit: 60,
  windowSeconds: 900,
};

type CategoryRow = {
  category_code: string;
  category_name: string;
};

type DesignRow = {
  id: string;
  design_code: string;
  design_name: string;
  design_description: string | null;
  design_version: number;
  aspect_ratio: string;
  layout_config: Record<string, unknown>;
  theme_config: Record<string, unknown>;
  decoration_config: Record<string, unknown>;
  is_featured: boolean;
  display_order: number;
  preview_bucket: string | null;
  preview_storage_path: string | null;
  category: CategoryRow | CategoryRow[] | null;
};

type SpecificationRow = {
  id: string;
  specification_code: string;
  specification_name: string;
  card_width_mm: number | string;
  card_height_mm: number | string;
  card_orientation: string;
  paper_type: string;
  paper_weight_gsm: number | null;
  print_sides: string;
  finish_type: string | null;
  fold_type: string;
  bleed_required: boolean;
  safe_margin_mm: number | string;
  supports_front_personalisation: boolean;
  supports_inside_personalisation: boolean;
  supports_back_personalisation: boolean;
  size_tier: "standard" | "large" | "giant" | "mega_giant";
  production_ready: boolean;
};

type PrintOptionRow = {
  id: string;
  option_code: string;
  option_name: string;
  description: string | null;
  print_method: string;
  finish_type: string | null;
  premium_option: boolean;
  estimated_production_hours: number | null;
  display_order: number;
  specification: SpecificationRow | SpecificationRow[] | null;
};

type PackagingRow = {
  id: string;
  packaging_code: string;
  packaging_name: string;
  description: string | null;
  packaging_type: string;
  packaging_material: string | null;
  packaging_size: string | null;
  brand_identity: string;
  supports_card_only_orders: boolean;
  supports_premium_orders: boolean;
  display_order: number;
};

function firstRelation<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

function isValidDimension(value: number | string): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

const handler = createEdgeHandler(async (request, context) => {
  const service = createServiceClient();
  const rateStore = createSupabaseRateLimitStore(service);
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getRequestIpIdentifier(request),
    store: rateStore,
  });

  const now = new Date().toISOString();

  const [designResult, printResult, packagingResult] = await Promise.all([
    service
      .from("gift_card_designs")
      .select("id,design_code,design_name,design_description,design_version,aspect_ratio,layout_config,theme_config,decoration_config,is_featured,display_order,preview_bucket,preview_storage_path,category:gift_design_categories(category_code,category_name)")
      .contains("supported_contexts", ["physical_surprise"])
      .eq("is_active", true)
      .eq("publication_status", "published")
      .or(`available_from.is.null,available_from.lte.${now}`)
      .or(`available_until.is.null,available_until.gt.${now}`)
      .order("display_order", { ascending: true })
      .limit(500),
    service
      .from("surprise_print_options")
      .select("id,option_code,option_name,description,print_method,finish_type,premium_option,estimated_production_hours,display_order,specification:surprise_print_specifications!inner(id,specification_code,specification_name,card_width_mm,card_height_mm,card_orientation,paper_type,paper_weight_gsm,print_sides,finish_type,fold_type,bleed_required,safe_margin_mm,supports_front_personalisation,supports_inside_personalisation,supports_back_personalisation,size_tier,production_ready)")
      .eq("country_code", "NG")
      .eq("currency_code", "NGN")
      .eq("is_customer_selectable", true)
      .eq("is_temporarily_unavailable", false)
      .eq("is_active", true)
      .eq("specification.is_active", true)
      .or(`available_from.is.null,available_from.lte.${now}`)
      .or(`available_until.is.null,available_until.gt.${now}`)
      .order("display_order", { ascending: true })
      .limit(100),
    service
      .from("surprise_packaging_options")
      .select("id,packaging_code,packaging_name,description,packaging_type,packaging_material,packaging_size,brand_identity,supports_card_only_orders,supports_premium_orders,display_order")
      .eq("country_code", "NG")
      .eq("currency_code", "NGN")
      .eq("supports_card_only_orders", true)
      .eq("is_active", true)
      .or(`available_from.is.null,available_from.lte.${now}`)
      .or(`available_until.is.null,available_until.gt.${now}`)
      .order("display_order", { ascending: true })
      .limit(100),
  ]);

  if (designResult.error || printResult.error || packagingResult.error) {
    return serviceUnavailableResponse(
      "The physical card collection is temporarily unavailable. Please try again.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  }

  const designs = ((designResult.data ?? []) as unknown as DesignRow[]).map((row) => {
    const category = firstRelation(row.category);
    return {
      id: row.id,
      code: row.design_code,
      name: row.design_name,
      description: row.design_description,
      version: row.design_version,
      aspect_ratio: row.aspect_ratio,
      layout: row.layout_config,
      theme: row.theme_config,
      decoration: row.decoration_config,
      featured: row.is_featured,
      display_order: row.display_order,
      category: category ? {
        code: category.category_code,
        name: category.category_name,
      } : null,
      preview: row.preview_bucket && row.preview_storage_path ? {
        bucket: row.preview_bucket,
        path: row.preview_storage_path,
      } : null,
    };
  });

  const printOptions = designs.length ? ((printResult.data ?? []) as unknown as PrintOptionRow[])
    .flatMap((row) => {
      const spec = firstRelation(row.specification);
      if (!spec) return [];
      const width = isValidDimension(spec.card_width_mm);
      const height = isValidDimension(spec.card_height_mm);
      if (width === null || height === null) return [];
      return [{
        id: row.id,
        code: row.option_code,
        name: row.option_name,
        description: row.description,
        print_method: row.print_method,
        finish: row.finish_type,
        premium: row.premium_option,
        estimated_production_hours: row.estimated_production_hours,
        display_order: row.display_order,
        size: {
          tier: spec.size_tier,
          label: ({
            standard: "Standard",
            large: "Large",
            giant: "Giant",
            mega_giant: "Mega-Giant",
          } as const)[spec.size_tier],
          width_mm: width,
          height_mm: height,
          orientation: spec.card_orientation,
          paper_type: spec.paper_type,
          paper_weight_gsm: spec.paper_weight_gsm,
          print_sides: spec.print_sides,
          finish: spec.finish_type,
          fold_type: spec.fold_type,
          bleed_required: spec.bleed_required,
          safe_margin_mm: Number(spec.safe_margin_mm),
          supports_front_personalisation: spec.supports_front_personalisation,
          supports_inside_personalisation: spec.supports_inside_personalisation,
          supports_back_personalisation: spec.supports_back_personalisation,
          production_ready: spec.production_ready,
          selection_status: spec.production_ready ? "production_ready" : "preference_only",
          production_notice: spec.production_ready ? null : "Preference only. Final printer proof and confirmed pricing are required before payment or dispatch.",
        },
      }];
    }) : [];

  const packagingOptions = ((packagingResult.data ?? []) as unknown as PackagingRow[])
    .map((row) => ({
      id: row.id,
      code: row.packaging_code,
      name: row.packaging_name,
      description: row.description,
      type: row.packaging_type,
      material: row.packaging_material,
      size: row.packaging_size,
      brand_identity: row.brand_identity,
      supports_premium_orders: row.supports_premium_orders,
      display_order: row.display_order,
    }));

  return successResponse({
    currency: "NGN",
    catalogue_version: "physical-card-catalogue-v1",
    designs,
    print_options: printOptions,
    packaging_options: packagingOptions,
    pricing: {
      status: "quote_required",
      message: "Final pricing is calculated securely after the delivery destination and all selections are confirmed.",
    },
  }, "Physical card catalogue loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "list-physical-card-catalogue", allowedMethods: ["GET"] });

Deno.serve(handler);
