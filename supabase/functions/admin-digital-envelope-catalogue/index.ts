/**
 * Rewario digital-envelope catalogue administration.
 * All operations require a verified global admin session. Artwork remains in
 * private storage; only short-lived signed preview URLs leave this function.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";
import { parseDigitalEnvelopeRendererConfig } from "../_shared/gift-envelope.ts";

const BUCKET = "rewario-digital-envelopes-private";
const POLICY: RateLimitPolicy = { name: "admin-digital-envelope-catalogue", limit: 45, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const ROLES = new Set(["envelope_exterior","envelope_flap","envelope_seal","envelope_interior","envelope_preview","envelope_texture","envelope_decoration"]);
const CONFIG_DEFAULT = { schemaVersion: 1, aspectRatio: "portrait", animation: { durationMs: 850, easing: "ease-in-out", enabled: true }, reducedMotion: "direct-reveal" };

function jsonError(message: string, requestId: string) {
  return badRequestResponse(message, { requestId });
}
function audit(service: any, actor: string, action: string, targetId: string, requestId: string, metadata: Record<string, unknown> = {}) {
  return service.from("audit_logs").insert({
    event_category: "administration",
    action,
    action_description: "Digital envelope catalogue administration",
    actor_type: "admin",
    actor_user_id: actor,
    actor_role_snapshot: "global_admin",
    actor_scope_snapshot: { scope_type: "global", scope_id: "*" },
    target_type: "digital_envelope_design",
    target_id: targetId,
    result: "success",
    request_id: requestId,
    metadata,
  });
}
async function loadDesigns(service: any) {
  const result = await service.from("digital_envelope_designs")
    .select("id,design_code,design_name,design_description,design_version,publication_status,is_active,supported_contexts,available_from,available_until,renderer_config,display_order,is_featured,created_at,updated_at,assets:digital_envelope_design_assets(id,asset_role,mime_type,is_active,is_required,created_at)")
    .order("updated_at", { ascending: false }).limit(100);
  if (result.error) throw new Error("Digital envelope designs could not be loaded.");
  const designs = [];
  for (const row of result.data ?? []) {
    const preview = (row.assets ?? []).find((asset: any) => asset.asset_role === "envelope_preview" && asset.is_active);
    let preview_url: string | null = null;
    if (preview) {
      const asset = await service.from("digital_envelope_design_assets").select("storage_bucket,storage_path").eq("id", preview.id).maybeSingle();
      if (!asset.error && asset.data) {
        const signed = await service.storage.from(asset.data.storage_bucket).createSignedUrl(asset.data.storage_path, 300);
        if (!signed.error) preview_url = signed.data?.signedUrl ?? null;
      }
    }
    designs.push({ ...row, preview_url });
  }
  return designs;
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_gift_operations", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });

  if (request.method === "GET") {
    const designs = await loadDesigns(service);
    return successResponse({ designs, limits: { max_asset_bytes: 15728640, allowed_mime_types: ["image/png","image/jpeg","image/webp"], signed_preview_ttl_seconds: 300 } }, "Digital envelope administration loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (request.headers.get("content-type")?.toLowerCase().includes("multipart/form-data")) {
    const form = await request.formData();
    const designId = String(form.get("design_id") ?? "");
    const role = String(form.get("asset_role") ?? "");
    const file = form.get("file");
    if (!UUID.test(designId) || !ROLES.has(role) || !(file instanceof File)) return jsonError("Select a valid design, asset role and image file.", context.requestId);
    if (file.size < 16 || file.size > 15728640) return jsonError("Artwork must be between 16 bytes and 15 MB.", context.requestId);
    const mime = file.type.toLowerCase();
    if (!["image/png","image/jpeg","image/webp"].includes(mime)) return jsonError("Only PNG, JPEG and WebP artwork are accepted.", context.requestId);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isPng = mime === "image/png" && bytes.length > 8 && [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
    const isJpeg = mime === "image/jpeg" && bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
    const isWebp = mime === "image/webp" && String.fromCharCode(...bytes.slice(0,4))==="RIFF" && String.fromCharCode(...bytes.slice(8,12))==="WEBP";
    if (!(isPng || isJpeg || isWebp)) return jsonError("The file contents do not match the declared image type.", context.requestId);
    const exists = await service.from("digital_envelope_designs").select("id").eq("id", designId).eq("publication_status", "draft").maybeSingle();
    if (exists.error || !exists.data) return jsonError("The selected draft was not found. Artwork can only be added to draft designs.", context.requestId);
    const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "webp";
    const path = designId + "/" + crypto.randomUUID() + "." + ext;
    const uploaded = await service.storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
    if (uploaded.error) throw new Error("Artwork upload failed. No public asset was created.");
    const inserted = await service.from("digital_envelope_design_assets").insert({
      design_id: designId, asset_role: role, storage_bucket: BUCKET, storage_path: path,
      mime_type: mime, is_active: true, is_required: ["envelope_exterior","envelope_flap","envelope_seal","envelope_preview"].includes(role),
    }).select("id").single();
    if (inserted.error) {
      await service.storage.from(BUCKET).remove([path]);
      throw new Error("Artwork metadata could not be saved; the uploaded object was rolled back.");
    }
    const logged = await audit(service, user.id, "digital_envelope_asset_uploaded", designId, context.requestId, { asset_id: inserted.data.id, asset_role: role, mime_type: mime, size_bytes: file.size });
    if (logged.error) throw new Error("Artwork was stored, but the audit record could not be confirmed. Contact platform support before continuing.");
    return successResponse({ asset_id: inserted.data.id, asset_role: role }, "Artwork uploaded to private storage.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const parsed = await parseJsonRequest(request, 16384);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return jsonError("A valid JSON object is required.", context.requestId);
  const body = parsed as Record<string, unknown>;
  const action = body.action;
  if (action === "create") {
    if (Object.keys(body).some(k=>!["action","design_code","design_name","design_description","display_order","renderer_config"].includes(k))) return jsonError("Unsupported design fields were supplied.", context.requestId);
    const code = typeof body.design_code === "string" ? body.design_code.trim().toLowerCase() : "";
    const name = typeof body.design_name === "string" ? body.design_name.trim() : "";
    const description = typeof body.design_description === "string" ? body.design_description.trim() : "";
    const order = body.display_order === undefined ? 0 : Number(body.display_order);
    if (!CODE.test(code) || !name || name.length > 120 || description.length > 500 || !Number.isInteger(order) || order < 0 || order > 10000) return jsonError("Provide a valid design code, name, description and display order.", context.requestId);
    let renderer;
    try { renderer = parseDigitalEnvelopeRendererConfig(body.renderer_config ?? CONFIG_DEFAULT); } catch { return jsonError("The renderer configuration is invalid.", context.requestId); }
    const created = await service.from("digital_envelope_designs").insert({
      design_code: code, design_name: name, design_description: description || null,
      renderer_config: renderer, display_order: order, created_by: user.id,
      supported_contexts: ["digital_gift"], publication_status: "draft", is_active: false,
    }).select("id").single();
    if (created.error) {
      if (created.error.code === "23505") return conflictResponse("That design code is already in use.", { requestId: context.requestId });
      throw new Error("The envelope design draft could not be created.");
    }
    const logged = await audit(service, user.id, "digital_envelope_design_created", created.data.id, context.requestId, { design_code: code });
    if (logged.error) throw new Error("Design draft was created, but its audit record could not be confirmed.");
    return successResponse({ id: created.data.id }, "Digital envelope draft created.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (action === "update") {
    if (Object.keys(body).some(k=>!["action","design_id","design_name","design_description","display_order","renderer_config"].includes(k)) || typeof body.design_id !== "string" || !UUID.test(body.design_id)) return jsonError("A valid design ID and supported fields are required.", context.requestId);
    const patch: Record<string, unknown> = {};
    if (body.design_name !== undefined) {
      if (typeof body.design_name !== "string" || !body.design_name.trim() || body.design_name.trim().length > 120) return jsonError("Design name is invalid.", context.requestId);
      patch.design_name = body.design_name.trim();
    }
    if (body.design_description !== undefined) {
      if (typeof body.design_description !== "string" || body.design_description.length > 500) return jsonError("Design description is invalid.", context.requestId);
      patch.design_description = body.design_description.trim() || null;
    }
    if (body.display_order !== undefined) {
      const order = Number(body.display_order); if (!Number.isInteger(order) || order < 0 || order > 10000) return jsonError("Display order is invalid.", context.requestId); patch.display_order = order;
    }
    if (body.renderer_config !== undefined) { try { patch.renderer_config = parseDigitalEnvelopeRendererConfig(body.renderer_config); } catch { return jsonError("Renderer configuration is invalid.", context.requestId); } }
    if (!Object.keys(patch).length) return jsonError("No editable fields were supplied.", context.requestId);
    patch.updated_at = new Date().toISOString();
    const updated = await service.from("digital_envelope_designs").update(patch).eq("id", body.design_id).eq("publication_status", "draft").select("id").maybeSingle();
    if (updated.error) throw new Error("The envelope draft could not be updated.");
    if (!updated.data) return conflictResponse("Only draft designs can be edited. Published designs are preserved for existing gifts.", { requestId: context.requestId });
    const logged = await audit(service, user.id, "digital_envelope_design_updated", body.design_id, context.requestId, { fields: Object.keys(patch) });
    if (logged.error) throw new Error("Design updated, but audit confirmation failed.");
    return successResponse({ id: body.design_id }, "Digital envelope draft updated.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (action === "publish" || action === "archive") {
    if (Object.keys(body).some(k=>!["action","design_id"].includes(k)) || typeof body.design_id !== "string" || !UUID.test(body.design_id)) return jsonError("A valid design ID is required.", context.requestId);
    const design = await service.from("digital_envelope_designs").select("id,design_code,design_name,design_version,renderer_config,publication_status,is_active,supported_contexts").eq("id", body.design_id).maybeSingle();
    if (design.error || !design.data) return jsonError("The selected envelope design was not found.", context.requestId);
    if (action === "archive") {
      const changed = await service.from("digital_envelope_designs").update({ publication_status: "archived", is_active: false, updated_at: new Date().toISOString() }).eq("id", body.design_id).select("id").maybeSingle();
      if (changed.error || !changed.data) throw new Error("The envelope design could not be archived.");
    } else {
      const assets = await service.from("digital_envelope_design_assets").select("asset_role,storage_bucket,storage_path,mime_type,is_active,is_required").eq("design_id", body.design_id).eq("is_active", true);
      if (assets.error) throw new Error("Artwork readiness could not be checked.");
      const required = ["envelope_exterior","envelope_flap","envelope_seal","envelope_preview"];
      const roles = new Set((assets.data ?? []).map((a: any)=>a.asset_role));
      if (required.some(role=>!roles.has(role))) return conflictResponse("Publication blocked: upload the exterior, flap, seal and preview artwork first.", { requestId: context.requestId });
      try { parseDigitalEnvelopeRendererConfig(design.data.renderer_config); } catch { return conflictResponse("Publication blocked: renderer configuration is invalid.", { requestId: context.requestId }); }
      const changed = await service.from("digital_envelope_designs").update({
        publication_status: "published", is_active: true, design_version: Number(design.data.design_version ?? 1) + (design.data.publication_status === "published" ? 1 : 0), updated_at: new Date().toISOString(),
      }).eq("id", body.design_id).select("id").maybeSingle();
      if (changed.error || !changed.data) throw new Error("The envelope design could not be published.");
    }
    const logged = await audit(service, user.id, action === "publish" ? "digital_envelope_design_published" : "digital_envelope_design_archived", body.design_id, context.requestId);
    if (logged.error) throw new Error("Catalogue state changed, but audit confirmation failed.");
    return successResponse({ id: body.design_id, status: action === "publish" ? "published" : "archived" }, action === "publish" ? "Digital envelope published." : "Digital envelope archived.", { requestId: context.requestId, cacheControl: "no-store" });
  }
  return jsonError("Unsupported digital envelope administration action.", context.requestId);
}, { functionName: "admin-digital-envelope-catalogue", allowedMethods: ["GET","POST"] });

Deno.serve(handler);
