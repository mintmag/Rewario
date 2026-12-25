import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { buildMediaStoragePath, getMediaTypeFromMimeType, validateMediaFile } from "../_shared/media.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse, jsonResponse } from "../_shared/response.ts";

const BUCKET = "rewario-gift-media-private";
const POLICY: RateLimitPolicy = { name: "upload-gift-media", limit: 12, windowSeconds: 900 };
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

function validConsent(value: unknown): boolean {
  return value === true;
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const body = await parseJsonRequest(request, 16 * 1024);
  const action = body?.action;

  if (action === "create") {
    const giftId = typeof body.gift_id === "string" ? body.gift_id : "";
    const mimeType = typeof body.mime_type === "string" ? body.mime_type.toLowerCase().split(";")[0] : "";
    const sizeBytes = Number(body.size_bytes);
    const fileName = typeof body.file_name === "string" ? body.file_name.slice(0, 180) : "gift-message";
    const mediaType = getMediaTypeFromMimeType(mimeType);
    if (!UUID.test(giftId)) throw new ValidationError("Choose a valid gift.", [{ path: "gift_id", message: "A valid gift is required." }]);
    if (!mediaType || !["audio", "video"].includes(mediaType)) throw new ValidationError("This recording format is not supported.", [{ path: "mime_type", message: "Choose a supported audio or video file." }]);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new ValidationError("The recording file is invalid.", [{ path: "size_bytes", message: "A valid file size is required." }]);
    if (!validConsent(body.sharing_consent)) throw new ValidationError("Please confirm that you have permission to share this recording.", [{ path: "sharing_consent", message: "Consent is required." }]);

    const gift = await service.from("digital_gifts")
      .select("id,status,sender_user_id")
      .eq("id", giftId)
      .eq("sender_user_id", user.id)
      .maybeSingle();
    if (gift.error || !gift.data || gift.data.status !== "draft") {
      return jsonResponse({ success: false, message: "This gift is not available for a media message." }, { status: 404, requestId: context.requestId });
    }

    const validation = validateMediaFile({
      fileName,
      mimeType,
      sizeBytes,
      category: mediaType === "audio" ? "gift_voice_message" : "gift_video_message",
    });
    if (!validation.valid || !validation.extension) {
      throw new ValidationError("This recording cannot be added. Please choose a supported file within the size limit.", validation.errors.map((message) => ({ path: "file", message })));
    }

    await ensurePrivateBucket(service);
    const mediaId = crypto.randomUUID();
    const storagePath = buildMediaStoragePath({
      area: "gifts",
      ownerId: user.id,
      resourceId: giftId,
      mediaId,
      extension: validation.extension,
    });
    const uploadToken = randomToken();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const purpose = mediaType === "audio" ? "sender_voice_greeting" : "sender_video_greeting";

    const asset = await service.from("media_assets").insert({
      id: mediaId,
      owner_user_id: user.id,
      media_type: mediaType,
      purpose,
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
      metadata: { gift_id: giftId, upload_source: "message_studio" },
    });
    if (asset.error) throw new Error("Your recording could not be prepared for upload.");

    const session = await service.from("media_upload_sessions").insert({
      media_id: mediaId,
      owner_user_id: user.id,
      upload_token_hash: await sha256(uploadToken),
      expected_mime_type: mimeType,
      expected_file_size_bytes: sizeBytes,
      status: "created",
      expires_at: expiresAt,
    });
    if (session.error) {
      await service.from("media_assets").delete().eq("id", mediaId);
      throw new Error("Your recording could not be prepared for upload.");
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
      confirmation_token: uploadToken,
      expires_at: expiresAt,
      max_bytes: mediaType === "audio" ? 25 * 1024 * 1024 : 100 * 1024 * 1024,
    }, "Your recording is ready to be added.", { requestId: context.requestId });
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
      .eq("owner_user_id", user.id)
      .maybeSingle();
    const asset = assetResult.data;
    if (assetResult.error || !asset || asset.storage_bucket !== BUCKET || asset.processing_status !== "upload_pending") {
      return jsonResponse({ success: false, message: "This recording upload is no longer available." }, { status: 404, requestId: context.requestId });
    }

    const sessionResult = await service.from("media_upload_sessions")
      .select("id,upload_token_hash,expected_file_size_bytes,expected_mime_type,status,expires_at")
      .eq("media_id", mediaId)
      .eq("owner_user_id", user.id)
      .maybeSingle();
    const session = sessionResult.data;
    if (sessionResult.error || !session || session.status !== "created" ||
        Date.parse(session.expires_at) <= Date.now() ||
        await sha256(confirmationToken) !== session.upload_token_hash) {
      return jsonResponse({ success: false, message: "This recording upload has expired. Please try again." }, { status: 410, requestId: context.requestId });
    }

    const giftId = typeof asset.metadata?.gift_id === "string" ? asset.metadata.gift_id : "";
    const gift = await service.from("digital_gifts")
      .select("id,status,sender_user_id")
      .eq("id", giftId)
      .eq("sender_user_id", user.id)
      .maybeSingle();
    if (gift.error || !gift.data || gift.data.status !== "draft") {
      return jsonResponse({ success: false, message: "This gift is no longer available for a media message." }, { status: 409, requestId: context.requestId });
    }

    const separator = asset.storage_path.lastIndexOf("/");
    const folder = asset.storage_path.slice(0, separator);
    const name = asset.storage_path.slice(separator + 1);
    const listed = await service.storage.from(BUCKET).list(folder, { search: name, limit: 10 });
    if (listed.error) throw new Error("Your recording upload could not be verified.");
    const object = listed.data.find((entry) => entry.name === name);
    const actualSize = Number(object?.metadata?.size ?? object?.metadata?.contentLength ?? 0);
    const actualMimeType = String(object?.metadata?.mimetype ?? object?.metadata?.contentType ?? "").toLowerCase();
    if (!object || actualSize !== Number(session.expected_file_size_bytes) ||
        (actualMimeType && actualMimeType !== session.expected_mime_type)) {
      throw new ValidationError("The recording did not upload completely. Please try again.", [{ path: "file", message: "The uploaded file could not be verified." }]);
    }

    const role = asset.media_type === "audio" ? "sender_voice_greeting" : "sender_video_greeting";
    const attached = await service.from("media_attachments").insert({
      media_id: mediaId,
      context_type: "digital_gift",
      context_id: giftId,
      attachment_role: role,
      created_by: user.id,
      metadata: {},
    });
    if (attached.error) {
      if (attached.error.code === "23505") throw new ValidationError("This gift already has a voice or video message of this type.", [{ path: "media", message: "Only one recording of each type can be added to a gift." }]);
      throw new Error("Your recording was uploaded but could not be attached. Please contact Rewario Support.");
    }

    const [assetUpdate, sessionUpdate] = await Promise.all([
      service.from("media_assets").update({ processing_status: "uploaded" }).eq("id", mediaId).eq("owner_user_id", user.id),
      service.from("media_upload_sessions").update({
        status: "completed",
        actual_file_size_bytes: actualSize,
        completed_at: new Date().toISOString(),
      }).eq("id", session.id).eq("status", "created"),
    ]);
    if (assetUpdate.error || sessionUpdate.error) {
      await service.from("media_attachments").delete().eq("media_id", mediaId).eq("created_by", user.id);
      throw new Error("Your recording could not be finalised. Please try again.");
    }

    return jsonResponse({
      success: true,
      message: "Your recording has been added to the gift.",
      data: { media_id: mediaId, media_type: asset.media_type, status: "uploaded" },
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  }

  throw new ValidationError("Choose a valid media action.", [{ path: "action", message: "Action must be create or complete." }]);
}, {
  functionName: "upload-gift-media",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
