/**
 * Privileged physical-card catalogue manager.
 * Admin reads are narrowly projected; writes require the dedicated permission,
 * strict action contracts and an append-only audit record.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-physical-card-catalogue", limit: 60, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(["set_specification_readiness", "set_print_option_visibility", "set_design_publication"]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_physical_card_catalogue", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  if (request.method === "GET") {
    const [designs, specifications, options] = await Promise.all([
      service.from("gift_card_designs")
        .select("id,design_code,design_name,design_description,design_version,aspect_ratio,is_featured,display_order,is_active,publication_status,supported_contexts,preview_bucket,preview_storage_path")
        .contains("supported_contexts", ["physical_surprise"])
        .order("display_order", { ascending: true }).limit(200),
      service.from("surprise_print_specifications")
        .select("id,specification_code,specification_name,size_tier,card_width_mm,card_height_mm,card_orientation,paper_type,paper_weight_gsm,print_sides,finish_type,fold_type,bleed_required,safe_margin_mm,supports_front_personalisation,supports_inside_personalisation,supports_back_personalisation,is_active,production_ready,production_readiness_note,production_ready_by,production_ready_at")
        .order("specification_code", { ascending: true }).limit(200),
      service.from("surprise_print_options")
        .select("id,option_code,option_name,description,print_method,finish_type,premium_option,estimated_production_hours,display_order,country_code,currency_code,is_active,is_customer_selectable,available_from,available_until,specification:surprise_print_specifications!inner(id,specification_code,specification_name,size_tier,production_ready,is_active)")
        .eq("country_code", "NG").eq("currency_code", "NGN")
        .order("display_order", { ascending: true }).limit(200),
    ]);
    if (designs.error || specifications.error || options.error) throw new Error("The physical-card catalogue could not be loaded.");
    return successResponse({
      designs: designs.data ?? [],
      specifications: specifications.data ?? [],
      print_options: options.data ?? [],
      policy: { customer_visibility_requires_published_design_and_active_NG_NGN_option_and_production_ready_specification: true },
    }, "Physical-card catalogue administration loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const parsed = await parseJsonRequest(request, 8192);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return badRequestResponse("A valid JSON object is required.", { requestId: context.requestId });
  }
  const body = parsed as Record<string, unknown>;
  const allowed = new Set(["action", "target_id", "enabled", "reason"]);
  if (Object.keys(body).some((key) => !allowed.has(key)) ||
      typeof body.action !== "string" || !ACTIONS.has(body.action) ||
      typeof body.target_id !== "string" || !UUID.test(body.target_id) ||
      typeof body.enabled !== "boolean" ||
      typeof body.reason !== "string" || body.reason.trim().length < 20 || body.reason.trim().length > 2000) {
    return badRequestResponse("Action, target, enabled state and a reason of at least 20 characters are required.", { requestId: context.requestId });
  }
  const reason = body.reason.trim();
  const now = new Date().toISOString();
  let targetType: "specification" | "print_option" | "design";
  let actionCode: string;
  let result: { error: { code?: string; message?: string } | null };

  if (body.action === "set_specification_readiness") {
    targetType = "specification";
    const current = await service.from("surprise_print_specifications").select("id").eq("id", body.target_id).maybeSingle();
    if (current.error || !current.data) return badRequestResponse("The print specification was not found.", { requestId: context.requestId });
    result = await service.from("surprise_print_specifications").update({
      production_ready: body.enabled,
      production_readiness_note: body.enabled ? reason : null,
      production_ready_by: body.enabled ? user.id : null,
      production_ready_at: body.enabled ? now : null,
    }).eq("id", body.target_id);
    actionCode = body.enabled ? "specification_readiness_enabled" : "specification_readiness_disabled";
  } else if (body.action === "set_print_option_visibility") {
    targetType = "print_option";
    if (body.enabled) {
      const option = await service.from("surprise_print_options")
        .select("id,country_code,currency_code,is_active,is_customer_selectable,available_from,available_until,specification:surprise_print_specifications!inner(id,is_active,production_ready)")
        .eq("id", body.target_id).maybeSingle();
      const spec = option.data?.specification as unknown as { is_active: boolean; production_ready: boolean } | { is_active: boolean; production_ready: boolean }[] | null;
      const linked = Array.isArray(spec) ? spec[0] : spec;
      const time = Date.now();
      if (option.error || !option.data || option.data.country_code !== "NG" || option.data.currency_code !== "NGN" ||
          !option.data.is_active || !linked?.is_active || !linked.production_ready ||
          (option.data.available_from && new Date(option.data.available_from).getTime() > time) ||
          (option.data.available_until && new Date(option.data.available_until).getTime() <= time)) {
        return conflictResponse("This option cannot be made visible until its NG/NGN availability and linked production-ready specification are verified.", { requestId: context.requestId });
      }
      const published = await service.from("gift_card_designs").select("id").contains("supported_contexts", ["physical_surprise"]).eq("is_active", true).eq("publication_status", "published").limit(1);
      if (published.error || !published.data?.length) return conflictResponse("Publish at least one active physical-card design before enabling a customer print option.", { requestId: context.requestId });
    }
    result = await service.from("surprise_print_options").update({ is_customer_selectable: body.enabled }).eq("id", body.target_id);
    actionCode = body.enabled ? "print_option_visibility_enabled" : "print_option_visibility_disabled";
  } else {
    targetType = "design";
    if (body.enabled) {
      const design = await service.from("gift_card_designs")
        .select("id,is_active,supported_contexts,preview_bucket,preview_storage_path")
        .eq("id", body.target_id).maybeSingle();
      if (design.error || !design.data || !design.data.is_active ||
          !Array.isArray(design.data.supported_contexts) || !design.data.supported_contexts.includes("physical_surprise") ||
          !design.data.preview_bucket || !design.data.preview_storage_path) {
        return conflictResponse("A design must be active, support physical surprises and have a preview asset before publication.", { requestId: context.requestId });
      }
    }
    result = await service.from("gift_card_designs").update({ publication_status: body.enabled ? "published" : "draft" }).eq("id", body.target_id);
    actionCode = body.enabled ? "design_published" : "design_unpublished";
  }

  if (result.error) {
    if (result.error.code === "23514") return badRequestResponse("The requested change violates the catalogue readiness rules.", { requestId: context.requestId });
    throw new Error("The physical-card catalogue change could not be saved.");
  }
  const audit = await service.from("physical_card_catalogue_admin_events").insert({
    actor_user_id: user.id, action_code: actionCode, target_type: targetType,
    target_id: body.target_id, reason, request_id: context.requestId,
  });
  if (audit.error) throw new Error("The catalogue change could not be confirmed in the audit trail. Refresh before retrying.");

  return successResponse({ action: actionCode, target_type: targetType, target_id: body.target_id, enabled: body.enabled, recorded_at: now },
    "Physical-card catalogue change recorded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-physical-card-catalogue", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
