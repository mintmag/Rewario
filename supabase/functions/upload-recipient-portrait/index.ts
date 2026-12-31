import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { buildMediaStoragePath, sanitizeMediaFileName } from "../_shared/media.ts";
import { inspectRecipientPortraitBytes, PORTRAIT_MAX_BYTES } from "../_shared/recipient-portrait.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse, jsonResponse } from "../_shared/response.ts";

const BUCKET = "rewario-recipient-portraits-private";
const POLICY: RateLimitPolicy = { name: "upload-recipient-portrait", limit: 8, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STYLES = ["framed", "circle", "editorial"] as const;
const CONSENT_VERSION = "recipient-portrait-consent-v1";

function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, "0")).join("");
}
async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}
async function ensurePrivateBucket(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const listed = await service.storage.listBuckets();
  if (listed.error) throw new Error("Private portrait storage could not be checked.");
  if (listed.data.some((bucket) => bucket.name === BUCKET)) return;
  const created = await service.storage.createBucket(BUCKET, {
    public: false,
    fileSizeLimit: PORTRAIT_MAX_BYTES,
    allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
  });
  if (created.error && !/already exists|duplicate/i.test(created.error.message)) {
    throw new Error("Private portrait storage is not available yet.");
  }
}
async function assertDraftAccess(service: ReturnType<typeof createSupabaseServiceRoleClient>, userId: string, type: string, id: string) {
  if (!UUID.test(id)) throw new ValidationError("Choose a valid gift or order.", [{ path: "context_id", message: "A valid draft reference is required." }]);
  if (type === "digital_gift") {
    const result = await service.from("digital_gifts").select("id,status,sender_user_id")
      .eq("id", id).eq("sender_user_id", userId).maybeSingle();
    if (result.error || !result.data || result.data.status !== "draft") {
      throw new ValidationError("This digital gift is not available for editing.", [{ path: "context_id", message: "Only your own draft gift can receive a portrait." }]);
    }
    return;
  }
  if (type === "physical_surprise") {
    const result = await service.from("surprise_orders").select("id,order_status,payment_status,sender_user_id,includes_physical_card")
      .eq("id", id).eq("sender_user_id", userId).maybeSingle();
    if (result.error || !result.data || result.data.order_status !== "draft" ||
        result.data.payment_status !== "unpaid" || result.data.includes_physical_card !== true) {
      throw new ValidationError("This physical card order is not available for editing.", [{ path: "context_id", message: "Only your own unpaid draft order with a physical card can receive a portrait." }]);
    }
    return;
  }
  throw new ValidationError("Choose a supported portrait destination.", [{ path: "context_type", message: "Portraits can be attached to digital gifts or physical surprise cards." }]);
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: POLICY, identifier: getUserRateLimitIdentifier(user.id), store: createSupabaseRateLimitStore(service) });
  const body = await parseJsonRequest(request, 16 * 1024);
  const action = body?.action;

  if (action === "create") {
    const contextType = typeof body.context_type === "string" ? body.context_type : "";
    const contextId = typeof body.context_id === "string" ? body.context_id : "";
    const mimeType = typeof body.mime_type === "string" ? body.mime_type.toLowerCase().split(";")[0] : "";
    const sizeBytes = Number(body.size_bytes);
    const style = typeof body.presentation_style === "string" ? body.presentation_style : "framed";
    const fileName = sanitizeMediaFileName(typeof body.file_name === "string" ? body.file_name.slice(0, 180) : "recipient-photo");
    if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType) ||
        !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > PORTRAIT_MAX_BYTES) {
      throw new ValidationError("This photo cannot be uploaded.", [{ path: "file", message: "Choose a JPEG, PNG or WebP photo no larger than 8 MB." }]);
    }
    if (!(STYLES as readonly string[]).includes(style)) {
      throw new ValidationError("Choose a valid portrait style.", [{ path: "presentation_style", message: "Select framed, circle or editorial." }]);
    }
    if (body.permission_consent !== true) {
      throw new ValidationError("Please confirm that you have permission to use this person's photo.", [{ path: "permission_consent", message: "Permission confirmation is required." }]);
    }
    await assertDraftAccess(service, user.id, contextType, contextId);
    await ensurePrivateBucket(service);

    const mediaId = crypto.randomUUID();
    const extension = mimeType === "image/jpeg" ? "jpg" : mimeType === "image/png" ? "png" : "webp";
    const storagePath = buildMediaStoragePath({ area: "portraits", ownerId: user.id, resourceId: contextId, mediaId, extension });
    const confirmationToken = randomToken();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const asset = await service.from("media_assets").insert({
      id: mediaId, owner_user_id: user.id, media_type: "image", purpose: "recipient_portrait",
      storage_bucket: BUCKET, storage_path: storagePath, original_filename: fileName,
      mime_type: mimeType, file_extension: extension, file_size_bytes: sizeBytes,
      processing_status: "upload_pending", moderation_status: "pending", privacy_status: "private",
      expires_at: expiresAt, owner_consent_confirmed: true, third_party_consent_confirmed: true,
      consent_recorded_at: new Date().toISOString(),
      metadata: { context_type: contextType, context_id: contextId, presentation_style: style, consent_version: CONSENT_VERSION, sanitisation_required: true },
    });
    if (asset.error) throw new Error("Your photo upload could not be prepared.");

    const session = await service.from("media_upload_sessions").insert({
      media_id: mediaId, owner_user_id: user.id, upload_token_hash: await sha256(confirmationToken),
      expected_mime_type: mimeType, expected_file_size_bytes: sizeBytes, status: "created", expires_at: expiresAt,
    });
    if (session.error) {
      await service.from("media_assets").delete().eq("id", mediaId).eq("owner_user_id", user.id);
      throw new Error("Your photo upload could not be prepared.");
    }
    const signed = await service.storage.from(BUCKET).createSignedUploadUrl(storagePath);
    if (signed.error || !signed.data?.token) {
      await service.from("media_upload_sessions").update({ status: "failed", failure_reason: "signed_upload_unavailable" }).eq("media_id", mediaId);
      await service.from("media_assets").update({ processing_status: "failed" }).eq("id", mediaId);
      throw new Error("Secure photo upload is temporarily unavailable.");
    }
    return createdResponse({
      media_id: mediaId, bucket: BUCKET, path: storagePath, upload_token: signed.data.token,
      confirmation_token: confirmationToken, expires_at: expiresAt, max_bytes: PORTRAIT_MAX_BYTES,
      required_next_step: "complete",
    }, "Your private photo upload is ready.", { requestId: context.requestId });
  }

  if (action === "complete") {
    const mediaId = typeof body.media_id === "string" ? body.media_id : "";
    const confirmationToken = typeof body.confirmation_token === "string" ? body.confirmation_token : "";
    if (!UUID.test(mediaId) || !/^[a-f0-9]{64}$/i.test(confirmationToken)) {
      throw new ValidationError("The photo upload could not be confirmed.", [{ path: "media_id", message: "A valid upload reference is required." }]);
    }
    const assetResult = await service.from("media_assets")
      .select("id,owner_user_id,media_type,purpose,storage_bucket,storage_path,file_size_bytes,mime_type,metadata,processing_status")
      .eq("id", mediaId).eq("owner_user_id", user.id).maybeSingle();
    const asset = assetResult.data;
    if (assetResult.error || !asset || asset.storage_bucket !== BUCKET ||
        asset.purpose !== "recipient_portrait" || asset.processing_status !== "upload_pending") {
      return jsonResponse({ success: false, message: "This photo upload is no longer available." }, { status: 404, requestId: context.requestId });
    }
    const targetType = String(asset.metadata?.context_type || "");
    const targetId = String(asset.metadata?.context_id || "");
    await assertDraftAccess(service, user.id, targetType, targetId);

    const sessionResult = await service.from("media_upload_sessions")
      .select("id,upload_token_hash,expected_file_size_bytes,expected_mime_type,status,expires_at")
      .eq("media_id", mediaId).eq("owner_user_id", user.id).maybeSingle();
    const session = sessionResult.data;
    if (sessionResult.error || !session || session.status !== "created" ||
        Date.parse(session.expires_at) <= Date.now() ||
        await sha256(confirmationToken) !== session.upload_token_hash) {
      return jsonResponse({ success: false, message: "This photo upload has expired. Please try again." }, { status: 410, requestId: context.requestId });
    }

    const downloaded = await service.storage.from(BUCKET).download(asset.storage_path);
    if (downloaded.error || !downloaded.data) throw new Error("Your uploaded photo could not be verified.");
    const bytes = new Uint8Array(await downloaded.data.arrayBuffer());
    if (bytes.byteLength !== Number(session.expected_file_size_bytes) || bytes.byteLength > PORTRAIT_MAX_BYTES) {
      throw new ValidationError("The photo upload is incomplete or too large.", [{ path: "file", message: "The uploaded photo size could not be verified." }]);
    }
    const inspection = inspectRecipientPortraitBytes(bytes, String(session.expected_mime_type));
    const attachment = await service.from("media_attachments").insert({
      media_id: mediaId, context_type: targetType, context_id: targetId,
      attachment_role: "recipient_portrait", created_by: user.id,
      metadata: { presentation_style: asset.metadata?.presentation_style || "framed", consent_version: CONSENT_VERSION },
    });
    if (attachment.error) {
      if (attachment.error.code === "23505") throw new ValidationError("A recipient photo is already attached to this card.", [{ path: "media", message: "Remove the existing photo before adding another." }]);
      throw new Error("Your photo was uploaded but could not be attached.");
    }
    const job = await service.from("media_processing_jobs").insert({
      media_id: mediaId, job_type: "sanitize_image", status: "queued", max_attempts: 3,
      input_metadata: { detected_mime_type: inspection.mimeType, width: inspection.width, height: inspection.height, remove_metadata: true, generate_derivative: true },
    });
    if (job.error) {
      await service.from("media_attachments").delete().eq("media_id", mediaId).eq("created_by", user.id);
      throw new Error("Your photo is uploaded but could not enter the secure processing queue.");
    }
    const [assetUpdate, sessionUpdate] = await Promise.all([
      service.from("media_assets").update({ processing_status: "processing", width: inspection.width, height: inspection.height, metadata: { ...asset.metadata, detected_mime_type: inspection.mimeType, sanitisation_required: true } }).eq("id", mediaId).eq("owner_user_id", user.id),
      service.from("media_upload_sessions").update({ status: "completed", actual_file_size_bytes: bytes.byteLength, completed_at: new Date().toISOString() }).eq("id", session.id).eq("status", "created"),
    ]);
    if (assetUpdate.error || sessionUpdate.error) {
      await service.from("media_attachments").delete().eq("media_id", mediaId).eq("created_by", user.id);
      await service.from("media_processing_jobs").update({ status: "cancelled" }).eq("media_id", mediaId).eq("status", "queued");
      throw new Error("Your photo could not be finalised. Please try again.");
    }
    return jsonResponse({
      success: true,
      message: "Your photo is securely queued for sanitisation. It will not appear on the card until processing is approved.",
      data: { media_id: mediaId, status: "processing", width: inspection.width, height: inspection.height },
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  }

  throw new ValidationError("Choose a valid photo action.", [{ path: "action", message: "Action must be create or complete." }]);
}, { functionName: "upload-recipient-portrait", allowedMethods: ["POST"] });

Deno.serve(handler);
