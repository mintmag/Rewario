/**
 * Rewario shared card-design library administration.
 *
 * Draft creation, private artwork upload, publication, pause and archive
 * require manage_gift_operations. Every upload records commercial-rights
 * provenance in the append-only administration audit stream. Customers
 * receive only signed preview URLs from the separate catalogue endpoints.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const BUCKET = "rewario-gift-designs-private";
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const POLICY: RateLimitPolicy = { name: "admin-gift-card-catalogue", limit: 45, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const CONTEXTS = new Set(["digital_gift", "physical_surprise"]);
const ASSET_ROLES = new Set(["preview", "background", "foreground", "decoration", "illustration", "logo", "border", "other"]);
const RIGHTS_BASES = new Set(["rewario_original", "commercial_license", "public_domain", "commissioned"]);
const MIME_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

function jsonError(message: string, requestId: string) {
  return badRequestResponse(message, { requestId });
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function requiredText(value: FormDataEntryValue | null, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function validHttpsUrl(value: string): boolean {
  if (!value) return false;
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }
  catch { return false; }
}
async function ensurePrivateBucket(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const existing = await service.storage.getBucket(BUCKET);
  if (!existing.error && existing.data) {
    if (existing.data.public !== false) throw new Error("The card artwork bucket must remain private.");
    return;
  }
  const created = await service.storage.createBucket(BUCKET, {
    public: false,
    fileSizeLimit: MAX_FILE_BYTES,
    allowedMimeTypes: Object.keys(MIME_EXTENSIONS),
  });
  if (!created.error) return;
  const retry = await service.storage.getBucket(BUCKET);
  if (retry.error || !retry.data || retry.data.public !== false) {
    throw new Error("The private card artwork bucket could not be prepared safely.");
  }
}
async function audit(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  actor: string,
  action: string,
  targetType: string,
  targetId: string,
  requestId: string,
  metadata: Record<string, unknown> = {},
) {
  return service.from("audit_logs").insert({
    event_category: "administration",
    action,
    action_description: "Rewario card-design library administration",
    actor_type: "admin",
    actor_user_id: actor,
    actor_role_snapshot: null,
    actor_scope_snapshot: { permission: "manage_gift_operations", scope_type: "global", scope_id: "*" },
    target_type: targetType,
    target_id: targetId,
    result: "success",
    request_id: requestId,
    metadata,
  });
}
function parseContexts(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2 ||
      value.some((item) => typeof item !== "string" || !CONTEXTS.has(item)) ||
      new Set(value).size !== value.length) return null;
  return [...value] as string[];
}
async function loadCatalogue(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const [categoryResult, designResult] = await Promise.all([
    service.from("gift_design_categories")
      .select("id,category_code,category_name,category_description,is_active,display_order")
      .order("display_order", { ascending: true }).limit(100),
    service.from("gift_card_designs")
      .select("id,category_id,design_code,design_name,design_description,design_type,supported_contexts,design_version,aspect_ratio,is_featured,is_premium,premium_price_minor,is_active,publication_status,available_from,available_until,display_order,preview_bucket,preview_storage_path,category:gift_design_categories(category_code,category_name,is_active),assets:gift_design_assets(id,asset_role,asset_name,mime_type,file_size_bytes,is_active,display_order)")
      .order("updated_at", { ascending: false }).limit(200),
  ]);
  if (categoryResult.error || designResult.error) throw new Error("The Rewario card-design library could not be loaded.");
  const assetIds = (designResult.data ?? []).flatMap((row: any) => (row.assets ?? []).map((asset: any) => asset.id)).filter((id: unknown): id is string => typeof id === "string");
  const assetAudits = assetIds.length
    ? await service.from("audit_logs").select("target_id,action,actor_user_id,metadata,occurred_at")
      .eq("target_type", "gift_design_asset")
      .in("target_id", assetIds)
      .in("action", ["gift_card_design_asset_uploaded", "gift_card_design_asset_reviewed"])
      .eq("result", "success")
      .order("occurred_at", { ascending: true })
    : { data: [], error: null };
  if (assetAudits.error) throw new Error("Artwork review records could not be loaded.");
  const auditsByAsset = new Map<string, any[]>();
  for (const entry of assetAudits.data ?? []) {
    const rows = auditsByAsset.get(entry.target_id) ?? [];
    rows.push(entry);
    auditsByAsset.set(entry.target_id, rows);
  }
  const designs = [];
  for (const row of designResult.data ?? []) {
    let previewUrl: string | null = null;
    if (row.preview_bucket && row.preview_storage_path) {
      const signed = await service.storage.from(row.preview_bucket).createSignedUrl(row.preview_storage_path, 300);
      if (!signed.error) previewUrl = signed.data?.signedUrl ?? null;
    }
    const assets = (row.assets ?? []).map((asset: any) => {
      const records = auditsByAsset.get(asset.id) ?? [];
      const upload = records.find((entry) => entry.action === "gift_card_design_asset_uploaded");
      const reviews = records.filter((entry) => entry.action === "gift_card_design_asset_reviewed");
      const latestReview = reviews[reviews.length - 1] ?? null;
      return { ...asset, uploaded_by: upload?.actor_user_id ?? null,
        review_status: latestReview?.metadata?.decision === "approved" || latestReview?.metadata?.decision === "rejected" ? latestReview.metadata.decision : "pending",
        reviewed_by: latestReview?.actor_user_id ?? null,
        version_history: [
          ...(upload ? [{ event: "uploaded", actor_user_id: upload.actor_user_id, occurred_at: upload.occurred_at,
            reason: upload.metadata?.reason ?? null, rights_provenance: upload.metadata?.rights_provenance ?? null }] : []),
          ...reviews.map((entry) => ({ event: "reviewed", actor_user_id: entry.actor_user_id,
            occurred_at: entry.occurred_at, decision: entry.metadata?.decision ?? "unknown",
            reason: entry.metadata?.reason ?? null, evidence_reference: entry.metadata?.evidence_reference ?? null })),
        ] };
    });
    const { preview_bucket: _bucket, preview_storage_path: _path, ...safeRow } = row;
    designs.push({ ...safeRow, assets, preview_url: previewUrl });
  }
  return {
    categories: categoryResult.data ?? [],
    designs,
    storage: { bucket: BUCKET, private: true, max_asset_bytes: MAX_FILE_BYTES, allowed_mime_types: Object.keys(MIME_EXTENSIONS) },
  };
}

async function restorePreviewAfterFailedUpload(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  designId: string,
  failedPreviewPath: string,
  previousPreviewBucket: string | null,
  previousPreviewPath: string | null,
  supersededAssetIds: string[],
) {
  if (supersededAssetIds.length) {
    const reactivated = await service.from("gift_design_assets").update({ is_active: true })
      .in("id", supersededAssetIds).eq("design_id", designId).eq("asset_role", "preview")
      .select("id");
    if (reactivated.error || (reactivated.data ?? []).length !== supersededAssetIds.length) {
      throw new Error("The previous preview versions could not all be restored after upload failure. Manual administrator reconciliation is required.");
    }
  }

  let pointerRestore = service.from("gift_card_designs")
    .update({ preview_bucket: previousPreviewBucket, preview_storage_path: previousPreviewPath })
    .eq("id", designId).eq("publication_status", "draft")
    .eq("preview_bucket", BUCKET).eq("preview_storage_path", failedPreviewPath);
  const restored = await pointerRestore.select("id").maybeSingle();
  if (restored.error || !restored.data) {
    if (supersededAssetIds.length) {
      const retiredAgain = await service.from("gift_design_assets").update({ is_active: false })
        .in("id", supersededAssetIds).eq("design_id", designId).eq("asset_role", "preview")
        .select("id");
      if (retiredAgain.error || (retiredAgain.data ?? []).length !== supersededAssetIds.length) {
        throw new Error("A concurrent preview change prevented rollback and prior artwork could not be safely re-retired. Manual administrator reconciliation is required.");
      }
    }
    throw new Error("A concurrent preview change prevented rollback. The newer preview was preserved; manual administrator reconciliation is required.");
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_gift_operations", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  if (request.method === "GET") {
    const data = await loadCatalogue(service);
    return successResponse(data, "Rewario card-design library loaded.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  if (request.headers.get("content-type")?.toLowerCase().includes("multipart/form-data")) {
    const form = await request.formData();
    const designId = requiredText(form.get("design_id"), 36);
    const role = requiredText(form.get("asset_role"), 24);
    const file = form.get("file");
    const reason = requiredText(form.get("reason"), 2000);
    const rightsBasis = requiredText(form.get("rights_basis"), 40);
    const licensor = requiredText(form.get("licensor"), 160);
    const licenseName = requiredText(form.get("license_name"), 160);
    const sourceUrl = requiredText(form.get("source_url"), 2048);
    const attribution = requiredText(form.get("attribution"), 500);
    const evidenceReference = requiredText(form.get("evidence_reference"), 512);
    const commercialUseConfirmed = form.get("commercial_use_confirmed") === "true";
    const modificationsAllowed = form.get("modifications_allowed") === "true";

    if (!UUID.test(designId) || !ASSET_ROLES.has(role) || !(file instanceof File)) {
      return jsonError("Select a valid draft design, artwork role and image file.", context.requestId);
    }
    if (reason.length < 20 || !RIGHTS_BASES.has(rightsBasis) || !licensor || !licenseName ||
        !commercialUseConfirmed || (rightsBasis !== "rewario_original" && !validHttpsUrl(sourceUrl))) {
      return jsonError("Provide a reason, rights basis, rights holder, licence name, commercial-use confirmation and required source details.", context.requestId);
    }
    if (rightsBasis === "commissioned" && !sourceUrl && !evidenceReference) {
      return jsonError("Commissioned artwork requires a source or contract/evidence reference.", context.requestId);
    }
    if (file.size < 16 || file.size > MAX_FILE_BYTES) {
      return jsonError("Artwork must be between 16 bytes and 15 MB.", context.requestId);
    }
    const mime = file.type.toLowerCase();
    if (!MIME_EXTENSIONS[mime]) return jsonError("Only PNG, JPEG and WebP artwork is accepted.", context.requestId);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const validPng = mime === "image/png" && bytes.length > 8 && [137,80,78,71,13,10,26,10].every((value,index)=>bytes[index]===value);
    const validJpeg = mime === "image/jpeg" && bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
    const validWebp = mime === "image/webp" && String.fromCharCode(...bytes.slice(0,4))==="RIFF" && String.fromCharCode(...bytes.slice(8,12))==="WEBP";
    if (!(validPng || validJpeg || validWebp)) return jsonError("The file contents do not match the declared image type.", context.requestId);

    const design = await service.from("gift_card_designs")
      .select("id,publication_status,is_active,preview_bucket,preview_storage_path")
      .eq("id", designId).maybeSingle();
    if (design.error || !design.data || design.data.publication_status !== "draft" || design.data.is_active) {
      return conflictResponse("Artwork can only be added to an inactive draft design.", { requestId: context.requestId });
    }
    await ensurePrivateBucket(service);
    const path = "cards/" + designId + "/" + crypto.randomUUID() + "." + MIME_EXTENSIONS[mime];
    const uploaded = await service.storage.from(BUCKET).upload(path, bytes, {
      contentType: mime, upsert: false, cacheControl: "31536000",
    });
    if (uploaded.error) throw new Error("Artwork upload failed. No public asset was created.");

    const inserted = await service.from("gift_design_assets").insert({
      design_id: designId,
      asset_role: role,
      asset_name: file.name.slice(0, 180) || role,
      storage_bucket: BUCKET,
      storage_path: path,
      mime_type: mime,
      file_size_bytes: file.size,
      is_active: true,
      is_required: role === "preview",
    }).select("id").single();
    if (inserted.error || !inserted.data) {
      await service.storage.from(BUCKET).remove([path]);
      throw new Error("Artwork metadata could not be saved; the uploaded object was rolled back.");
    }

    const previousPreviewBucket = design.data.preview_bucket;
    const previousPreviewPath = design.data.preview_storage_path;
    const previousActivePreviews = role === "preview"
      ? await service.from("gift_design_assets").select("id")
        .eq("design_id", designId).eq("asset_role", "preview").eq("is_active", true)
      : { data: [], error: null };
    if (previousActivePreviews.error) {
      await service.from("gift_design_assets").delete().eq("id", inserted.data.id);
      await service.storage.from(BUCKET).remove([path]);
      throw new Error("Existing preview versions could not be checked; replacement was cancelled.");
    }
    const supersededAssetIds = (previousActivePreviews.data ?? [])
      .map((asset: { id: string }) => asset.id).filter((id: string) => id !== inserted.data.id);
    if (role === "preview") {
      let previewUpdate = service.from("gift_card_designs")
        .update({ preview_bucket: BUCKET, preview_storage_path: path, updated_by: user.id, updated_at: new Date().toISOString() })
        .eq("id", designId).eq("publication_status", "draft");
      previewUpdate = previousPreviewBucket === null
        ? previewUpdate.is("preview_bucket", null)
        : previewUpdate.eq("preview_bucket", previousPreviewBucket);
      previewUpdate = previousPreviewPath === null
        ? previewUpdate.is("preview_storage_path", null)
        : previewUpdate.eq("preview_storage_path", previousPreviewPath);
      const updated = await previewUpdate.select("id").maybeSingle();
      if (updated.error || !updated.data) {
        await service.from("gift_design_assets").delete().eq("id", inserted.data.id);
        await service.storage.from(BUCKET).remove([path]);
        throw new Error("The design preview could not be linked; the upload was rolled back.");
      }
      if (supersededAssetIds.length) {
        const retired = await service.from("gift_design_assets").update({ is_active: false })
          .in("id", supersededAssetIds).eq("design_id", designId).eq("asset_role", "preview");
        if (retired.error) {
          await restorePreviewAfterFailedUpload(service, designId, path, previousPreviewBucket, previousPreviewPath, supersededAssetIds);
          await service.from("gift_design_assets").delete().eq("id", inserted.data.id);
          await service.storage.from(BUCKET).remove([path]);
          throw new Error("The previous preview could not be safely retired; replacement was rolled back.");
        }
      }
    }

    const rights = {
      asset_id: inserted.data.id,
      asset_role: role,
      rights_basis: rightsBasis,
      licensor,
      license_name: licenseName,
      source_url: sourceUrl || null,
      attribution: attribution || null,
      evidence_reference: evidenceReference || null,
      commercial_use_confirmed: true,
      modifications_allowed: modificationsAllowed,
      mime_type: mime,
      size_bytes: file.size,
      supersedes_asset_ids: role === "preview" ? supersededAssetIds : [],
    };
    const logged = await audit(service, user.id, "gift_card_design_asset_uploaded", "gift_design_asset", inserted.data.id, context.requestId, {
      design_id: designId, reason, rights_provenance: rights,
    });
    if (logged.error) {
      if (role === "preview") {
        await restorePreviewAfterFailedUpload(service, designId, path, previousPreviewBucket, previousPreviewPath, supersededAssetIds);
      }
      await service.from("gift_design_assets").delete().eq("id", inserted.data.id);
      await service.storage.from(BUCKET).remove([path]);
      throw new Error("Artwork and metadata were rolled back because the rights audit could not be confirmed.");
    }
    return successResponse({ asset_id: inserted.data.id, asset_role: role }, "Artwork uploaded privately and commercial-rights provenance audited.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  const parsed = await parseJsonRequest(request, 16384);
  if (!isRecord(parsed)) return jsonError("A valid JSON object is required.", context.requestId);
  const body = parsed;
  const action = body.action;

  if (action === "create") {
    if (Object.keys(body).some((key) => !["action","design_code","design_name","design_description","category_id","supported_contexts","aspect_ratio","display_order"].includes(key))) {
      return jsonError("Unsupported design fields were supplied.", context.requestId);
    }
    const code = typeof body.design_code === "string" ? body.design_code.trim().toLowerCase() : "";
    const name = typeof body.design_name === "string" ? body.design_name.trim() : "";
    const description = typeof body.design_description === "string" ? body.design_description.trim() : "";
    const categoryId = typeof body.category_id === "string" ? body.category_id : "";
    const contexts = parseContexts(body.supported_contexts);
    const aspect = typeof body.aspect_ratio === "string" ? body.aspect_ratio : "portrait";
    const order = body.display_order === undefined ? 100 : Number(body.display_order);
    if (!CODE.test(code) || !name || name.length > 120 || description.length > 500 ||
        !UUID.test(categoryId) || !contexts || !["portrait","landscape","square","custom"].includes(aspect) ||
        !Number.isInteger(order) || order < 0 || order > 10000) {
      return jsonError("Provide a valid code, name, category, context, aspect ratio and display order.", context.requestId);
    }
    const category = await service.from("gift_design_categories").select("id").eq("id", categoryId).eq("is_active", true).maybeSingle();
    if (category.error || !category.data) return jsonError("Choose an active card-design category.", context.requestId);
    const created = await service.from("gift_card_designs").insert({
      category_id: categoryId,
      design_code: code,
      design_name: name,
      design_description: description || null,
      design_type: "standard",
      supported_contexts: contexts,
      design_version: 1,
      aspect_ratio: aspect,
      layout_config: {},
      theme_config: {},
      typography_config: {},
      decoration_config: {},
      is_premium: false,
      is_featured: false,
      is_active: false,
      publication_status: "draft",
      display_order: order,
      created_by: user.id,
      updated_by: user.id,
    }).select("id").single();
    if (created.error || !created.data) {
      if (created.error?.code === "23505") return conflictResponse("That card-design code is already in use.", { requestId: context.requestId });
      throw new Error("The card-design draft could not be created.");
    }
    const logged = await audit(service, user.id, "gift_card_design_created", "gift_card_design", created.data.id, context.requestId, {
      design_code: code, supported_contexts: contexts, category_id: categoryId,
    });
    if (logged.error) throw new Error("The card-design draft was created, but its audit record could not be confirmed.");
    return successResponse({ id: created.data.id }, "Card-design draft created. Upload licensed preview artwork before publication.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  if (action === "update") {
    if (Object.keys(body).some((key) => !["action","design_id","design_name","design_description","category_id","supported_contexts","aspect_ratio","display_order"].includes(key)) ||
        typeof body.design_id !== "string" || !UUID.test(body.design_id)) {
      return jsonError("A valid design ID and supported fields are required.", context.requestId);
    }
    const patch: Record<string, unknown> = { updated_by: user.id, updated_at: new Date().toISOString() };
    if (body.design_name !== undefined) {
      if (typeof body.design_name !== "string" || !body.design_name.trim() || body.design_name.trim().length > 120) return jsonError("Design name is invalid.", context.requestId);
      patch.design_name = body.design_name.trim();
    }
    if (body.design_description !== undefined) {
      if (typeof body.design_description !== "string" || body.design_description.length > 500) return jsonError("Design description is invalid.", context.requestId);
      patch.design_description = body.design_description.trim() || null;
    }
    if (body.category_id !== undefined) {
      if (typeof body.category_id !== "string" || !UUID.test(body.category_id)) return jsonError("Design category is invalid.", context.requestId);
      const category = await service.from("gift_design_categories").select("id").eq("id", body.category_id).eq("is_active", true).maybeSingle();
      if (category.error || !category.data) return jsonError("Choose an active card-design category.", context.requestId);
      patch.category_id = body.category_id;
    }
    if (body.supported_contexts !== undefined) {
      const contexts = parseContexts(body.supported_contexts);
      if (!contexts) return jsonError("Choose one or more supported gifting contexts.", context.requestId);
      patch.supported_contexts = contexts;
    }
    if (body.aspect_ratio !== undefined) {
      if (typeof body.aspect_ratio !== "string" || !["portrait","landscape","square","custom"].includes(body.aspect_ratio)) return jsonError("Aspect ratio is invalid.", context.requestId);
      patch.aspect_ratio = body.aspect_ratio;
    }
    if (body.display_order !== undefined) {
      const order = Number(body.display_order);
      if (!Number.isInteger(order) || order < 0 || order > 10000) return jsonError("Display order is invalid.", context.requestId);
      patch.display_order = order;
    }
    if (Object.keys(patch).length <= 2) return jsonError("No editable fields were supplied.", context.requestId);
    const updated = await service.from("gift_card_designs").update(patch)
      .eq("id", body.design_id).eq("publication_status", "draft").select("id").maybeSingle();
    if (updated.error) throw new Error("The card-design draft could not be updated.");
    if (!updated.data) return conflictResponse("Only draft designs can be edited. Create a new version instead of changing a published design.", { requestId: context.requestId });
    const logged = await audit(service, user.id, "gift_card_design_updated", "gift_card_design", body.design_id, context.requestId, {
      fields: Object.keys(patch),
    });
    if (logged.error) throw new Error("The design was updated, but audit confirmation failed.");
    return successResponse({ id: body.design_id }, "Card-design draft updated.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (action === "review_asset") {
    if (Object.keys(body).some((key) => !["action","asset_id","decision","reason","evidence_reference"].includes(key)) ||
        typeof body.asset_id !== "string" || !UUID.test(body.asset_id) ||
        !["approved","rejected"].includes(String(body.decision)) ||
        typeof body.reason !== "string" || body.reason.trim().length < 20 || body.reason.trim().length > 2000 ||
        typeof body.evidence_reference !== "string" || body.evidence_reference.trim().length < 8 || body.evidence_reference.trim().length > 512) {
      return jsonError("A valid artwork asset, review decision and reason of at least 20 characters are required.", context.requestId);
    }
    const assetResult = await service.from("gift_design_assets").select("id,design_id,asset_role,is_active,design:gift_card_designs!inner(publication_status)")
      .eq("id", body.asset_id).maybeSingle();
    const assetDesign = Array.isArray(assetResult.data?.design) ? assetResult.data.design[0] : assetResult.data?.design;
    if (assetResult.error || !assetResult.data || !assetResult.data.is_active || assetResult.data.asset_role !== "preview" || assetDesign?.publication_status !== "draft") {
      return conflictResponse("The selected active preview artwork could not be found.", { requestId: context.requestId });
    }
    const uploadAudit = await service.from("audit_logs").select("actor_user_id,metadata")
      .eq("target_type", "gift_design_asset").eq("target_id", body.asset_id)
      .eq("action", "gift_card_design_asset_uploaded").eq("result", "success")
      .order("occurred_at", { ascending: false }).limit(1).maybeSingle();
    if (uploadAudit.error || !uploadAudit.data) throw new Error("The original artwork upload and rights record could not be verified.");
    if (uploadAudit.data.actor_user_id === user.id) {
      return conflictResponse("Independent review required: the artwork uploader cannot approve their own asset.", { requestId: context.requestId });
    }
    const priorReview = await service.from("audit_logs").select("id")
      .eq("target_type", "gift_design_asset").eq("target_id", body.asset_id)
      .eq("action", "gift_card_design_asset_reviewed").eq("result", "success")
      .order("occurred_at", { ascending: false }).limit(1).maybeSingle();
    if (priorReview.error) throw new Error("The existing artwork review state could not be verified.");
    if (priorReview.data) {
      return conflictResponse("This artwork version has already been reviewed. Upload a new version if another independent review is required.", { requestId: context.requestId });
    }
    const rights = uploadAudit.data.metadata?.rights_provenance;
    if (!isRecord(rights) || !RIGHTS_BASES.has(String(rights.rights_basis)) || rights.commercial_use_confirmed !== true ||
        typeof rights.licensor !== "string" || !rights.licensor.trim() ||
        typeof rights.license_name !== "string" || !rights.license_name.trim()) {
      return conflictResponse("The artwork has incomplete commercial-rights evidence and cannot be reviewed as approved.", { requestId: context.requestId });
    }
    const logged = await audit(service, user.id, "gift_card_design_asset_reviewed", "gift_design_asset", body.asset_id, context.requestId, {
      design_id: assetResult.data.design_id, decision: body.decision, reason: body.reason.trim(), evidence_reference: body.evidence_reference.trim(),
      uploader_user_id: uploadAudit.data.actor_user_id, rights_basis: rights.rights_basis,
    });
    if (logged.error?.code === "23505") {
      return conflictResponse("This artwork version has already been reviewed. Upload a new version if another independent review is required.", { requestId: context.requestId });
    }
    if (logged.error) throw new Error("The artwork review could not be recorded.");
    return successResponse({ asset_id: body.asset_id, decision: body.decision }, "Artwork review recorded.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  if (action === "publish" || action === "pause" || action === "archive") {
    if (Object.keys(body).some((key) => !["action","design_id","reason"].includes(key)) ||
        typeof body.design_id !== "string" || !UUID.test(body.design_id) ||
        typeof body.reason !== "string" || body.reason.trim().length < 20 || body.reason.trim().length > 2000) {
      return jsonError("A valid design ID and a reason of at least 20 characters are required.", context.requestId);
    }
    const designResult = await service.from("gift_card_designs")
      .select("id,design_code,publication_status,is_active,is_premium,supported_contexts,preview_bucket,preview_storage_path,category:gift_design_categories!inner(is_active)")
      .eq("id", body.design_id).eq("category.is_active", true).maybeSingle();
    if (designResult.error || !designResult.data) return jsonError("The selected card design or its category was not found.", context.requestId);
    const design = designResult.data as Record<string, unknown>;
    if (action === "publish") {
      if (design.publication_status === "archived" || design.is_premium === true) {
        return conflictResponse("Archived or premium designs cannot be published through the launch catalogue workflow.", { requestId: context.requestId });
      }
      if (typeof design.preview_bucket !== "string" || typeof design.preview_storage_path !== "string") {
        return conflictResponse("Publication blocked: upload an active preview image to this draft first.", { requestId: context.requestId });
      }
      const preview = await service.from("gift_design_assets")
        .select("id,storage_bucket,storage_path,is_active,mime_type")
        .eq("design_id", body.design_id).eq("asset_role", "preview").eq("is_active", true)
        .eq("storage_bucket", design.preview_bucket).eq("storage_path", design.preview_storage_path)
        .maybeSingle();
      if (preview.error || !preview.data || design.preview_bucket !== preview.data.storage_bucket ||
          design.preview_storage_path !== preview.data.storage_path ||
          !["image/png","image/jpeg","image/webp"].includes(preview.data.mime_type)) {
        return conflictResponse("Publication blocked: upload an active preview image to this draft first.", { requestId: context.requestId });
      }
      const rightsResult = await service.from("audit_logs")
        .select("metadata,actor_user_id")
        .eq("target_type", "gift_design_asset")
        .eq("target_id", preview.data.id)
        .eq("action", "gift_card_design_asset_uploaded")
        .eq("result", "success")
        .order("occurred_at", { ascending: false }).limit(5);
      if (rightsResult.error) throw new Error("Commercial-rights evidence could not be verified.");
      const verifiedUpload = (rightsResult.data ?? []).find((entry: any) => {
        const rights = entry.metadata?.rights_provenance;
        return isRecord(rights) && RIGHTS_BASES.has(String(rights.rights_basis)) &&
          rights.commercial_use_confirmed === true && typeof rights.licensor === "string" &&
          rights.licensor.trim().length > 0 && typeof rights.license_name === "string" &&
          rights.license_name.trim().length > 0;
      });
      if (!verifiedUpload) return conflictResponse("Publication blocked: no recorded commercial-use provenance exists for the preview artwork.", { requestId: context.requestId });
      const reviewResult = await service.from("audit_logs").select("actor_user_id,metadata")
        .eq("target_type", "gift_design_asset").eq("target_id", preview.data.id)
        .eq("action", "gift_card_design_asset_reviewed").eq("result", "success")
        .order("occurred_at", { ascending: false }).limit(1).maybeSingle();
      if (reviewResult.error) throw new Error("Independent artwork review could not be verified.");
      if (!reviewResult.data || reviewResult.data.metadata?.decision !== "approved" ||
          typeof reviewResult.data.metadata?.evidence_reference !== "string" ||
          reviewResult.data.metadata.evidence_reference.trim().length < 8 ||
          reviewResult.data.actor_user_id === verifiedUpload.actor_user_id) {
        return conflictResponse("Publication blocked: the preview artwork needs an independent administrator's approval after upload.", { requestId: context.requestId });
      }
      if (!parseContexts(design.supported_contexts)) return conflictResponse("Publication blocked: at least one supported gifting context is required.", { requestId: context.requestId });
      const changed = await service.from("gift_card_designs").update({
        publication_status: "published", is_active: true, updated_by: user.id, updated_at: new Date().toISOString(),
      }).eq("id", body.design_id).eq("publication_status", design.publication_status)
        .eq("is_active", design.is_active).select("id").maybeSingle();
      if (changed.error || !changed.data) {
        return conflictResponse("The design changed during publication. Refresh the catalogue and review its current state.", { requestId: context.requestId });
      }
    } else if (action === "pause") {
      const changed = await service.from("gift_card_designs").update({
        is_active: false, updated_by: user.id, updated_at: new Date().toISOString(),
      }).eq("id", body.design_id).eq("publication_status", "published").eq("is_active", true).select("id").maybeSingle();
      if (changed.error || !changed.data) return conflictResponse("Only an active published card design can be paused.", { requestId: context.requestId });
    } else {
      const changed = await service.from("gift_card_designs").update({
        publication_status: "archived", is_active: false, updated_by: user.id, updated_at: new Date().toISOString(),
      }).eq("id", body.design_id).eq("publication_status", design.publication_status)
        .eq("is_active", design.is_active).select("id").maybeSingle();
      if (changed.error || !changed.data) return conflictResponse("The design changed during archiving. Refresh the catalogue and try again.", { requestId: context.requestId });
    }
    const logged = await audit(service, user.id, "gift_card_design_" + action, "gift_card_design", body.design_id, context.requestId, {
      reason: body.reason.trim(), supported_contexts: design.supported_contexts,
    });
    if (logged.error) {
      const previousStatus = design.publication_status;
      const previousActive = design.is_active === true;
      const restore = await service.from("gift_card_designs").update({
        publication_status: previousStatus, is_active: previousActive,
        updated_by: user.id, updated_at: new Date().toISOString(),
      }).eq("id", body.design_id)
        .eq("publication_status", action === "archive" ? "archived" : "published")
        .eq("is_active", action === "publish").select("id").maybeSingle();
      if (restore.error || !restore.data) {
        throw new Error("The catalogue audit failed and the previous design state could not be restored automatically. Manual administrator reconciliation is required.");
      }
      throw new Error("The catalogue action was rolled back because its audit record could not be confirmed.");
    }
    return successResponse({ id: body.design_id, status: action }, "Card-design " + action + " action recorded.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  return jsonError("Unsupported card-design administration action.", context.requestId);
}, { functionName: "admin-gift-card-catalogue", allowedMethods: ["GET","POST"] });

Deno.serve(handler);
