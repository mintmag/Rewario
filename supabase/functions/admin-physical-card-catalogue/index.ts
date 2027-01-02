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
const FINISH_TYPES = new Set(["matte","gloss","soft_touch","textured","metallic","uncoated","custom"]);
function isHttpsEvidenceUrl(value: string): boolean {
  if (!value) return false;
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }
  catch { return false; }
}
async function recordCreationAudit(service: any, actor: string, action: string, targetType: string, targetId: string, reason: string, requestId: string, metadata: Record<string, unknown>) {
  return service.from("audit_logs").insert({
    event_category: "administration", action, action_description: "Physical card supplier specification administration",
    actor_type: "admin", actor_user_id: actor, actor_role_snapshot: null,
    actor_scope_snapshot: { permission: "manage_physical_card_catalogue", scope_type: "global", scope_id: "*" }, target_type: targetType,
    target_id: targetId, result: "success", request_id: requestId, metadata: { reason, ...metadata },
  });
}
const ACTIONS = new Set(["set_specification_readiness", "set_print_option_visibility", "set_print_option_availability", "set_design_publication"]);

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
        .select("id,specification_code,specification_name,size_tier,card_width_mm,card_height_mm,card_orientation,paper_type,paper_weight_gsm,print_sides,finish_type,fold_type,bleed_required,safe_margin_mm,supports_front_personalisation,supports_inside_personalisation,supports_back_personalisation,is_active,production_ready,production_readiness_note,production_ready_by,production_ready_at,metadata")
        .order("specification_code", { ascending: true }).limit(200),
      service.from("surprise_print_options")
        .select("id,option_code,option_name,description,print_method,finish_type,premium_option,estimated_production_hours,display_order,country_code,currency_code,is_active,is_customer_selectable,is_temporarily_unavailable,available_from,available_until,base_price_minor,setup_fee_minor,additional_copy_fee_minor,metadata,specification:surprise_print_specifications!inner(id,specification_code,specification_name,size_tier,production_ready,is_active)")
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

  if (body.action === "create_specification") {
    const allowedFields = new Set([
      "action","specification_code","specification_name","description","card_width_mm","card_height_mm",
      "card_orientation","paper_type","paper_weight_gsm","print_sides","finish_type","fold_type",
      "bleed_required","safe_margin_mm","supports_front_personalisation","supports_inside_personalisation",
      "supports_back_personalisation","supports_full_bleed","size_tier","supplier_name","supplier_reference",
      "evidence_reference","evidence_url","reason",
    ]);
    if (Object.keys(body).some((key) => !allowedFields.has(key))) return badRequestResponse("Unsupported print-specification fields were supplied.", { requestId: context.requestId });
    const code = typeof body.specification_code === "string" ? body.specification_code.trim().toLowerCase() : "";
    const name = typeof body.specification_name === "string" ? body.specification_name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const width = Number(body.card_width_mm), height = Number(body.card_height_mm);
    const safeMargin = Number(body.safe_margin_mm);
    const gsm = body.paper_weight_gsm === "" || body.paper_weight_gsm === null || body.paper_weight_gsm === undefined ? null : Number(body.paper_weight_gsm);
    const orientation = body.card_orientation;
    const paper = typeof body.paper_type === "string" ? body.paper_type.trim() : "";
    const printSides = body.print_sides;
    const finish = body.finish_type === "" ? null : body.finish_type;
    const fold = body.fold_type;
    const tier = body.size_tier;
    const supplierName = typeof body.supplier_name === "string" ? body.supplier_name.trim() : "";
    const supplierReference = typeof body.supplier_reference === "string" ? body.supplier_reference.trim() : "";
    const evidenceReference = typeof body.evidence_reference === "string" ? body.evidence_reference.trim() : "";
    const evidenceUrl = typeof body.evidence_url === "string" ? body.evidence_url.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const booleans = ["bleed_required","supports_front_personalisation","supports_inside_personalisation","supports_back_personalisation","supports_full_bleed"];
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(code) || !name || name.length > 120 || description.length > 500 ||
        !Number.isFinite(width) || width <= 0 || width > 1000 || !Number.isFinite(height) || height <= 0 || height > 1000 ||
        !["portrait","landscape","square","custom"].includes(String(orientation)) || paper.length < 2 || paper.length > 100 ||
        (gsm !== null && (!Number.isInteger(gsm) || gsm <= 0 || gsm > 2000)) || !["single","double"].includes(String(printSides)) ||
        (finish !== null && !FINISH_TYPES.has(String(finish))) || !["none","half_fold","gate_fold","z_fold","custom"].includes(String(fold)) ||
        !["standard","large","giant","mega_giant"].includes(String(tier)) || !Number.isFinite(safeMargin) || safeMargin < 0 || safeMargin > 50 ||
        booleans.some((key) => typeof body[key] !== "boolean") || supplierName.length < 2 || supplierName.length > 160 ||
        supplierReference.length < 2 || supplierReference.length > 160 || reason.length < 20 || reason.length > 2000 ||
        (evidenceUrl !== "" && !isHttpsEvidenceUrl(evidenceUrl)) || (!evidenceReference && !isHttpsEvidenceUrl(evidenceUrl))) {
      return badRequestResponse("Enter valid supplier-confirmed dimensions, material, finish, size tier, supplier and evidence details.", { requestId: context.requestId });
    }
    const created = await service.from("surprise_print_specifications").insert({
      specification_code: code, specification_name: name, description: description || null,
      card_width_mm: width, card_height_mm: height, card_orientation: orientation, paper_type: paper,
      paper_weight_gsm: gsm, print_sides: printSides, finish_type: finish, fold_type: fold,
      bleed_required: body.bleed_required, safe_margin_mm: safeMargin,
      supports_front_personalisation: body.supports_front_personalisation,
      supports_inside_personalisation: body.supports_inside_personalisation,
      supports_back_personalisation: body.supports_back_personalisation,
      supports_full_bleed: body.supports_full_bleed, size_tier: tier,
      is_active: true, production_ready: false, production_readiness_note: null,
      production_ready_by: null, production_ready_at: null,
      metadata: { supplier_evidence: { supplier_name: supplierName, supplier_reference: supplierReference, evidence_reference: evidenceReference || null, evidence_url: evidenceUrl || null, recorded_by: user.id, recorded_at: new Date().toISOString() } },
    }).select("id").single();
    if (created.error || !created.data) {
      if (created.error?.code === "23505") return conflictResponse("That print-specification code is already in use.", { requestId: context.requestId });
      throw new Error("The supplier print specification could not be created.");
    }
    const logged = await recordCreationAudit(service, user.id, "physical_print_specification_created", "specification", created.data.id, reason, context.requestId, {
      specification_code: code, supplier_name: supplierName, supplier_reference: supplierReference, evidence_reference: evidenceReference || null, evidence_url: evidenceUrl || null,
    });
    if (logged.error) {
      await service.from("surprise_print_specifications").delete().eq("id", created.data.id);
      throw new Error("The specification was rolled back because its audit record could not be confirmed.");
    }
    return successResponse({ id: created.data.id, production_ready: false }, "Supplier specification saved as inactive for customer selection until production readiness is verified.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (body.action === "create_print_option") {
    const allowedFields = new Set([
      "action","option_code","option_name","description","specification_id","print_method","finish_type",
      "premium_option","base_price_minor","setup_fee_minor","additional_copy_fee_minor","estimated_production_hours",
      "supplier_name","supplier_reference","evidence_reference","evidence_url","reason",
    ]);
    if (Object.keys(body).some((key) => !allowedFields.has(key))) return badRequestResponse("Unsupported print-option fields were supplied.", { requestId: context.requestId });
    const code = typeof body.option_code === "string" ? body.option_code.trim().toLowerCase() : "";
    const name = typeof body.option_name === "string" ? body.option_name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const specificationId = typeof body.specification_id === "string" ? body.specification_id : "";
    const method = body.print_method;
    const finish = body.finish_type === "" ? null : body.finish_type;
    const premium = body.premium_option === true;
    const basePrice = Number(body.base_price_minor);
    const setupFee = Number(body.setup_fee_minor);
    const copyFee = Number(body.additional_copy_fee_minor);
    const productionHours = body.estimated_production_hours === "" || body.estimated_production_hours === null ? null : Number(body.estimated_production_hours);
    const supplierName = typeof body.supplier_name === "string" ? body.supplier_name.trim() : "";
    const supplierReference = typeof body.supplier_reference === "string" ? body.supplier_reference.trim() : "";
    const evidenceReference = typeof body.evidence_reference === "string" ? body.evidence_reference.trim() : "";
    const evidenceUrl = typeof body.evidence_url === "string" ? body.evidence_url.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(code) || !name || name.length > 120 || description.length > 500 ||
        !UUID.test(specificationId) || !["digital","offset","specialty","other"].includes(String(method)) ||
        (finish !== null && !FINISH_TYPES.has(String(finish))) || typeof body.premium_option !== "boolean" ||
        !Number.isSafeInteger(basePrice) || basePrice < 1 || !Number.isSafeInteger(setupFee) || setupFee < 0 ||
        !Number.isSafeInteger(copyFee) || copyFee < 0 ||
        (productionHours !== null && (!Number.isInteger(productionHours) || productionHours < 0 || productionHours > 10000)) ||
        supplierName.length < 2 || supplierName.length > 160 || supplierReference.length < 2 || supplierReference.length > 160 ||
        reason.length < 20 || reason.length > 2000 || (evidenceUrl !== "" && !isHttpsEvidenceUrl(evidenceUrl)) || (!evidenceReference && !isHttpsEvidenceUrl(evidenceUrl))) {
      return badRequestResponse("Enter valid print pricing, a linked specification, supplier and evidence details.", { requestId: context.requestId });
    }
    const specification = await service.from("surprise_print_specifications").select("id,metadata,is_active").eq("id", specificationId).maybeSingle();
    const specificationMetadata = specification.data?.metadata as unknown as Record<string, unknown> | null;
    const supplierEvidence = specificationMetadata?.supplier_evidence as Record<string, unknown> | undefined;
    if (specification.error || !specification.data || specification.data.is_active !== true ||
        !supplierEvidence || typeof supplierEvidence.supplier_name !== "string" ||
        typeof supplierEvidence.supplier_reference !== "string" || (!supplierEvidence.evidence_reference && !supplierEvidence.evidence_url)) {
      return badRequestResponse("Choose a specification with recorded supplier evidence.", { requestId: context.requestId });
    }
    const created = await service.from("surprise_print_options").insert({
      option_code: code, option_name: name, description: description || null,
      specification_id: specificationId, print_method: method, finish_type: finish,
      premium_option: premium, country_code: "NG", currency_code: "NGN",
      base_price_minor: basePrice, setup_fee_minor: setupFee, additional_copy_fee_minor: copyFee,
      estimated_production_hours: productionHours, is_active: true,
      is_customer_selectable: false, is_temporarily_unavailable: true,
      metadata: { supplier_evidence: { supplier_name: supplierName, supplier_reference: supplierReference, evidence_reference: evidenceReference || null, evidence_url: evidenceUrl || null, recorded_by: user.id, recorded_at: new Date().toISOString() } },
    }).select("id").single();
    if (created.error || !created.data) {
      if (created.error?.code === "23505") return conflictResponse("That print-option code is already in use.", { requestId: context.requestId });
      throw new Error("The supplier print option could not be created.");
    }
    const logged = await recordCreationAudit(service, user.id, "physical_print_option_created", "print_option", created.data.id, reason, context.requestId, {
      option_code: code, specification_id: specificationId, supplier_name: supplierName, supplier_reference: supplierReference,
      evidence_reference: evidenceReference || null, evidence_url: evidenceUrl || null, base_price_minor: basePrice,
    });
    if (logged.error) {
      await service.from("surprise_print_options").delete().eq("id", created.data.id);
      throw new Error("The print option was rolled back because its audit record could not be confirmed.");
    }
    return successResponse({ id: created.data.id, is_customer_selectable: false }, "Supplier print option saved but hidden from customers until specification readiness and availability are verified.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const allowed = new Set(["action", "target_id", "enabled", "reason"]);
  if (Object.keys(body).some((key) => !allowed.has(key)) ||
      typeof body.action !== "string" || !ACTIONS.has(body.action) ||
      typeof body.target_id !== "string" || !UUID.test(body.target_id) ||
      typeof body.enabled !== "boolean" ||
      typeof body.reason !== "string" || body.reason.trim().length < 20 || body.reason.trim().length > 2000) {
    return badRequestResponse("Action, target, enabled state and a reason of at least 20 characters are required.", { requestId: context.requestId });
  }
  const reason = body.reason.trim();
  if (body.action === "set_specification_readiness" && body.enabled === true) {
    const specification = await service.from("surprise_print_specifications")
      .select("metadata").eq("id", body.target_id).maybeSingle();
    const metadata = specification.data?.metadata as unknown as Record<string, unknown> | null;
    const supplierEvidence = metadata?.supplier_evidence as Record<string, unknown> | undefined;
    if (specification.error || !specification.data || !supplierEvidence ||
        typeof supplierEvidence.supplier_name !== "string" ||
        typeof supplierEvidence.supplier_reference !== "string" ||
        (!supplierEvidence.evidence_reference && !supplierEvidence.evidence_url)) {
      return conflictResponse("Production readiness blocked: record the supplier, specification reference and supporting evidence first.", { requestId: context.requestId });
    }
  }
  const actionCode = body.action === "set_specification_readiness"
    ? (body.enabled ? "specification_readiness_enabled" : "specification_readiness_disabled")
    : body.action === "set_print_option_visibility"
    ? (body.enabled ? "print_option_visibility_enabled" : "print_option_visibility_disabled")
    : body.action === "set_print_option_availability"
    ? (body.enabled ? "print_option_resumed" : "print_option_paused")
    : (body.enabled ? "design_published" : "design_unpublished");

  const result = await service.rpc("apply_physical_card_catalogue_admin_action", {
    p_actor_user_id: user.id,
    p_action_code: actionCode,
    p_target_id: body.target_id,
    p_reason: reason,
    p_request_id: context.requestId,
  });
  if (result.error) {
    const code = (result.error as { code?: string }).code;
    if (code === "42501") return badRequestResponse("You are not authorised to perform this catalogue action.", { requestId: context.requestId });
    if (code === "22023") return badRequestResponse("The catalogue action details are invalid.", { requestId: context.requestId });
    if (code === "P0002") return badRequestResponse("The selected catalogue record was not found.", { requestId: context.requestId });
    if (code === "55000") return conflictResponse("The record does not meet the production and publication requirements for this action.", { requestId: context.requestId });
    throw new Error("The physical-card catalogue change could not be confirmed.");
  }
  return successResponse(result.data, "Physical-card catalogue change recorded atomically with its audit event.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-physical-card-catalogue", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
