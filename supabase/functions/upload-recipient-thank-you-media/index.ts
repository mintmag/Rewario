import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { buildMediaStoragePath, getMediaTypeFromMimeType, validateMediaFile } from "../_shared/media.ts";
import { resolveRecipientThankYouContext } from "../_shared/recipient-thank-you.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse, jsonResponse } from "../_shared/response.ts";

const BUCKET = "rewario-gift-media-private";
const IP_POLICY: RateLimitPolicy = { name: "recipient-thank-you-media-ip", limit: 6, windowSeconds: 900 };
const CODE_POLICY: RateLimitPolicy = { name: "recipient-thank-you-media-code", limit: 3, windowSeconds: 3600 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

async function ensurePrivateBucket(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const listed = await service.storage.listBuckets();
  if (listed.error) throw new Error("Private media storage could not be checked.");
  if (listed.data.some((bucket) => bucket.name === BUCKET)) return;
  const created = await service.storage.createBucket(BUCKET, {
    public: false,
    fileSizeLimit: 100 * 1024 * 1024,
    allowedMimeTypes: [
      "audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg",
      "video/webm", "video/mp4", "video/quicktime",
    ],
  });
  if (created.error && !/already exists|duplicate/i.test(created.error.message)) {
    throw new Error("Private media storage is not available yet.");
  }
}

function mediaPurpose(mediaType: "audio" | "video") {
  return mediaType === "audio" ? "recipient_thank_you_audio" : "recipient_thank_you_video";
}

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 8192);
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  const ip = getRequestIpIdentifier(request);
  await requireRateLimit({ policy: IP_POLICY, identifier: ip, store: limiter });

  const action = typeof body.action === "string" ? body.action : "";
  const giftCode = typeof body.gift_code === "string" ? body.gift_code.trim().toUpperCase() : "";
  await requireRateLimit({ policy: CODE_POLICY, identifier: ip + ":code:" + giftCode, store: limiter });
  const recipientContext = await resolveRecipientThankYouContext(service, giftCode);
  if (!recipientContext) return jsonResponse({ success: false, message: "This gift code is not available." }, { status: 404, requestId: context.requestId });
  if (!recipientContext.isEligible || !recipientContext.isWithinWindow) {
    return jsonResponse({ success: false, message: "The thank-you response window is not available for this gift." }, { status: 410, requestId: context.requestId });
  }

  if (action === "create") {
    const mimeType = typeof body.mime_type === "string" ? body.mime_type.toLowerCase().split(";")[0] : "";
    const sizeBytes = Number(body.size_bytes);
    const fileName = typeof body.file_name === "string" ? body.file_name.slice(0, 180) : "recipient-thank-you";
    const mediaType = getMediaTypeFromMimeType(mimeType);
    if (!mediaType || !["audio", "video"].includes(mediaType)) {
      throw new ValidationError("Choose a supported voice note or video.", [{ path: "mime_type", message: "Use a supported audio or video format." }]);
    }
    if (mediaType === "audio" && !recipientContext.policy.allowVoice) {
      throw new ValidationError("Voice responses are currently unavailable.", [{ path: "mime_type", message: "Choose another response type." }]);
    }
    if (mediaType === "video" && !recipientContext.policy.allowVideo) {
      throw new ValidationError("Video responses are currently unavailable.", [{ path: "mime_type", message: "Choose another response type." }]);
    }
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
      throw new ValidationError("The recording file is invalid.", [{ path: "size_bytes", message: "A valid file size is required." }]);
    }
    const maxBytes = mediaType === "audio" ? 25 * 1024 * 1024 : 50 * 1024 * 1024;
    if (sizeBytes > maxBytes) {
      throw new ValidationError("The recording is too large.", [{ path: "size_bytes", message: "Keep voice notes under 25 MB and videos under 50 MB." }]);
    }
    if (body.sharing_consent !== true) {
      throw new ValidationError("Please confirm that you have permission to share this recording.", [{ path: "sharing_consent", message: "Consent is required." }]);
    }
    const validation = validateMediaFile({
      fileName,
      mimeType,
      sizeBytes,
      category: mediaType === "audio" ? "gift_voice_message" : "gift_video_message",
    });
    if (!validation.valid || !validation.extension) {
      throw new ValidationError("This recording cannot be added. Choose a supported file within the size limit.", validation.errors.map((message) => ({ path: "file", message })));
    }

    await ensurePrivateBucket(service);
    const mediaId = crypto.randomUUID();
    const storagePath = buildMediaStoragePath({
      area: "gifts",
      ownerId: recipientContext.senderUserId,
      resourceId: recipientContext.contextId,
      mediaId,
      extension: validation.extension,
    });
    const confirmationToken = randomToken();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const metadata = recipientContext.contextType === "digital_gift"
      ? { gift_id: recipientContext.contextId, gift_code_hash: await sha256(giftCode), upload_source: "recipient_thank_you", uploaded_by_role: "recipient" }
      : { surprise_order_id: recipientContext.contextId, gift_code_hash: await sha256(giftCode), upload_source: "recipient_thank_you", uploaded_by_role: "recipient" };

    const asset = await service.from("media_assets").insert({
      id: mediaId,
      owner_user_id: recipientContext.senderUserId,
      media_type: mediaType,
      purpose: mediaPurpose(mediaType),
      storage_bucket: BUCKET,
      storage_path: storagePath,
      original_filename: fileName,
      mime_type: mimeType,
      file_extension: validation.extension,
      file_size_bytes: sizeBytes,
      processing_status: "upload_pending",
      moderation_status: "pending",
      privacy_status: "private",
      expires_at: expiresAt,
      owner_consent_confirmed: true,
      third_party_consent_confirmed: true,
      consent_recorded_at: new Date().toISOString(),
      metadata,
    });
    if (asset.error) throw new Error("Your thank-you recording could not be prepared for upload.");

    const session = await service.from("media_upload_sessions").insert({
      media_id: mediaId,
      owner_user_id: recipientContext.senderUserId,
      upload_token_hash: await sha256(confirmationToken),
      expected_mime_type: mimeType,
      expected_file_size_bytes: sizeBytes,
      status: "created",
      expires_at: expiresAt,
    });
    if (session.error) {
      await service.from("media_assets").delete().eq("id", mediaId);
      throw new Error("Your thank-you recording could not be prepared for upload.");
    }

    const signed = await service.storage.from(BUCKET).createSignedUploadUrl(storagePath);
    if (signed.error || !signed.data?.token) {
      await service.from("media_upload_sessions").update({ status: "failed", failure_reason: "signed_upload_unavailable" }).eq("media_id", mediaId);
      await service.from("media_assets").update({ processing_status: "failed" }).eq("id", mediaId);
      throw new Error("Secure media upload is temporarily unavailable.");
    }

    return createdResponse({
      media_id: mediaId,
      bucket: BUCKET,
      path: storagePath,
      upload_token: signed.data.token,
      confirmation_token: confirmationToken,
      expires_at: expiresAt,
      max_bytes: maxBytes,
    }, "Your private thank-you recording is ready to upload.", { requestId: context.requestId });
  }

  if (action === "complete") {
    const mediaId = typeof body.media_id === "string" ? body.media_id : "";
    const confirmationToken = typeof body.confirmation_token === "string" ? body.confirmation_token : "";
    if (!UUID.test(mediaId) || !/^[a-f0-9]{64}$/i.test(confirmationToken)) {
      throw new ValidationError("The recording upload could not be confirmed.", [{ path: "media_id", message: "A valid upload reference is required." }]);
    }
    const assetResult = await service.from("media_assets")
      .select("id,owner_user_id,media_type,purpose,storage_bucket,storage_path,file_size_bytes,metadata,processing_status")
      .eq("id", mediaId)
      .eq("owner_user_id", recipientContext.senderUserId)
      .maybeSingle();
    const asset = assetResult.data;
    if (assetResult.error || !asset || asset.storage_bucket !== BUCKET || asset.processing_status !== "upload_pending") {
      return jsonResponse({ success: false, message: "This recording upload is no longer available." }, { status: 404, requestId: context.requestId });
    }
    const expectedContextId = recipientContext.contextId;
    const assetContextId = recipientContext.contextType === "digital_gift"
      ? (typeof asset.metadata?.gift_id === "string" ? asset.metadata.gift_id : "")
      : (typeof asset.metadata?.surprise_order_id === "string" ? asset.metadata.surprise_order_id : "");
    if (assetContextId !== expectedContextId || asset.metadata?.upload_source !== "recipient_thank_you" ||
        asset.metadata?.gift_code_hash !== await sha256(giftCode)) {
      return jsonResponse({ success: false, message: "This recording does not belong to the supplied gift code." }, { status: 404, requestId: context.requestId });
    }

    const sessionResult = await service.from("media_upload_sessions")
      .select("id,upload_token_hash,expected_file_size_bytes,expected_mime_type,status,expires_at")
      .eq("media_id", mediaId)
      .eq("owner_user_id", recipientContext.senderUserId)
      .maybeSingle();
    const session = sessionResult.data;
    if (sessionResult.error || !session || session.status !== "created" ||
        Date.parse(session.expires_at) <= Date.now() ||
        await sha256(confirmationToken) !== session.upload_token_hash) {
      return jsonResponse({ success: false, message: "This recording upload has expired. Please try again." }, { status: 410, requestId: context.requestId });
    }

    const separator = asset.storage_path.lastIndexOf("/");
    const folder = asset.storage_path.slice(0, separator);
    const name = asset.storage_path.slice(separator + 1);
    const listed = await service.storage.from(BUCKET).list(folder, { search: name, limit: 10 });
    if (listed.error) throw new Error("Your thank-you recording could not be verified.");
    const object = listed.data.find((entry) => entry.name === name);
    const actualSize = Number(object?.metadata?.size ?? object?.metadata?.contentLength ?? 0);
    const actualMimeType = String(object?.metadata?.mimetype ?? object?.metadata?.contentType ?? "").toLowerCase();
    if (!object || actualSize !== Number(session.expected_file_size_bytes) ||
        (actualMimeType && actualMimeType !== session.expected_mime_type)) {
      throw new ValidationError("The recording did not upload completely. Please try again.", [{ path: "file", message: "The uploaded file could not be verified." }]);
    }

    const attached = await service.from("media_attachments").insert({
      media_id: mediaId,
      context_type: recipientContext.contextType,
      context_id: recipientContext.contextId,
      attachment_role: "recipient_thank_you_media",
      created_by: recipientContext.senderUserId,
      metadata: { uploaded_by_role: "recipient" },
    });
    if (attached.error) {
      if (attached.error.code === "23505") {
        throw new ValidationError("A voice or video response has already been uploaded for this gift.", [{ path: "media", message: "Only one private recording can be attached to a gift." }]);
      }
      throw new Error("Your recording was uploaded but could not be attached. Please contact Rewario Support.");
    }

    const [assetUpdate, sessionUpdate] = await Promise.all([
      service.from("media_assets").update({ processing_status: "uploaded", expires_at: null }).eq("id", mediaId).eq("owner_user_id", recipientContext.senderUserId),
      service.from("media_upload_sessions").update({
        status: "completed",
        actual_file_size_bytes: actualSize,
        completed_at: new Date().toISOString(),
      }).eq("id", session.id).eq("status", "created"),
    ]);
    if (assetUpdate.error || sessionUpdate.error) {
      await service.from("media_attachments").delete().eq("media_id", mediaId).eq("created_by", recipientContext.senderUserId);
      throw new Error("Your thank-you recording could not be finalised. Please try again.");
    }

    return jsonResponse({
      success: true,
      message: "Your private thank-you recording has been uploaded.",
      data: { media_id: mediaId, media_type: asset.media_type, moderation_status: "pending" },
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  }

  throw new ValidationError("Choose a valid media action.", [{ path: "action", message: "Action must be create or complete." }]);
}, {
  functionName: "upload-recipient-thank-you-media",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
