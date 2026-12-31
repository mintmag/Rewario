import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { buildMediaStoragePath, getMediaTypeFromMimeType, validateMediaFile } from "../_shared/media.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse, jsonResponse } from "../_shared/response.ts";

const BUCKET = "rewario-gift-media-private";
const POLICY: RateLimitPolicy = { name: "upload-service-media", limit: 12, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type ContextType = "physical_surprise" | "corporate_gift";

function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, "0")).join("");
}
async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}
function contextInput(body: Record<string, unknown>): { type: ContextType; id: string } {
  const type = body.context_type;
  const id = typeof body.context_id === "string" ? body.context_id : "";
  if ((type !== "physical_surprise" && type !== "corporate_gift") || !UUID.test(id)) {
    throw new ValidationError("Choose a valid gift.", [{ path: "context_id", message: "A valid gift reference is required." }]);
  }
  return { type, id };
}
async function ensurePrivateBucket(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const listed = await service.storage.listBuckets();
  if (listed.error) throw new Error("Private media storage could not be checked.");
  if (listed.data.some((bucket) => bucket.name === BUCKET)) return;
  const created = await service.storage.createBucket(BUCKET, {
    public: false,
    fileSizeLimit: 100 * 1024 * 1024,
    allowedMimeTypes: ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "video/webm", "video/mp4", "video/quicktime"],
  });
  if (created.error && !/already exists|duplicate/i.test(created.error.message)) {
    throw new Error("Private media storage is not available yet.");
  }
}
async function assertContextAccess(service: ReturnType<typeof createSupabaseServiceRoleClient>, userId: string, context: {type:ContextType;id:string}) {
  if (context.type === "physical_surprise") {
    const result = await service.from("surprise_orders")
      .select("id,sender_user_id,order_status,payment_status,order_type")
      .eq("id", context.id).eq("sender_user_id", userId).maybeSingle();
    if (result.error || !result.data || result.data.order_type !== "card_only" ||
        result.data.order_status !== "draft" || result.data.payment_status !== "unpaid") {
      throw new ValidationError("This physical card order is not available for a recording.", [{ path: "context_id", message: "Only your unpaid card order draft can be edited." }]);
    }
    return;
  }

  const item = await service.from("corporate_gift_batch_items")
    .select("id,batch_id,item_status")
    .eq("id", context.id).maybeSingle();
  if (item.error || !item.data || !["pending", "validated"].includes(item.data.item_status)) {
    throw new ValidationError("This corporate gift is not available for a recording.", [{ path: "context_id", message: "Choose an editable corporate gift item." }]);
  }
  const batch = await service.from("corporate_gift_batches")
    .select("id,corporate_account_id,campaign_id,batch_status")
    .eq("id", item.data.batch_id).maybeSingle();
  if (batch.error || !batch.data || batch.data.batch_status !== "draft") {
    throw new ValidationError("This corporate gift batch is not open for editing.", [{ path: "context_id", message: "Only a draft corporate batch can be edited." }]);
  }
  const campaign = await service.from("corporate_gifting_campaigns")
    .select("id,corporate_account_id,campaign_status")
    .eq("id", batch.data.campaign_id).maybeSingle();
  if (campaign.error || !campaign.data || campaign.data.corporate_account_id !== batch.data.corporate_account_id ||
      campaign.data.campaign_status !== "draft") {
    throw new ValidationError("This corporate campaign is not open for editing.", [{ path: "context_id", message: "Only a draft campaign can be edited." }]);
  }
  const account = await service.from("corporate_accounts")
    .select("id,owner_user_id,account_status,verification_status")
    .eq("id", batch.data.corporate_account_id)
    .maybeSingle();
  if (account.error || !account.data || account.data.account_status !== "active" ||
      account.data.verification_status !== "verified") {
    throw new ValidationError("This corporate account is not currently available for gifting.", [{ path: "context_id", message: "The corporate account must be active and verified." }]);
  }
  const isAccountOwner = account.data.owner_user_id === userId;
  const membership = await service.from("corporate_members")
    .select("id,member_role,member_status")
    .eq("corporate_account_id", batch.data.corporate_account_id)
    .eq("user_id", userId)
    .eq("member_status", "active")
    .in("member_role", ["owner", "business_admin", "campaign_manager"])
    .maybeSingle();
  if (membership.error || (!membership.data && !isAccountOwner)) {
    throw new ValidationError("You do not have permission to edit this corporate gift.", [{ path: "context_id", message: "An active corporate campaign manager is required." }]);
  }
}
function attachmentDetails(contextType: ContextType, mediaType: "audio"|"video") {
  if (contextType === "physical_surprise") return {
    area: "surprises",
    purpose: mediaType === "audio" ? "sender_voice_greeting" : "sender_video_greeting",
    role: mediaType === "audio" ? "card_audio" : "card_video",
  };
  return {
    area: "corporate",
    purpose: "corporate_greeting",
    role: mediaType === "audio" ? "corporate_audio_greeting" : "corporate_video_greeting",
  };
}
const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: POLICY, identifier: getUserRateLimitIdentifier(user.id), store: createSupabaseRateLimitStore(service) });
  const body = await parseJsonRequest(request, 16 * 1024);
  const action = body?.action;

  if (action === "create") {
    const target = contextInput(body);
    const mimeType = typeof body.mime_type === "string" ? body.mime_type.toLowerCase().split(";")[0] : "";
    const sizeBytes = Number(body.size_bytes);
    const fileName = typeof body.file_name === "string" ? body.file_name.slice(0, 180) : "gift-message";
    const mediaType = getMediaTypeFromMimeType(mimeType);
    if (!mediaType || !["audio", "video"].includes(mediaType)) throw new ValidationError("This recording format is not supported.", [{ path: "mime_type", message: "Choose a supported audio or video file." }]);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new ValidationError("The recording file is invalid.", [{ path: "size_bytes", message: "A valid file size is required." }]);
    if (body.sharing_consent !== true) throw new ValidationError("Please confirm that you have permission to share this recording.", [{ path: "sharing_consent", message: "Consent is required." }]);
    await assertContextAccess(service, user.id, target);
    const validation = validateMediaFile({ fileName, mimeType, sizeBytes, category: mediaType === "audio" ? "gift_voice_message" : "gift_video_message" });
    if (!validation.valid || !validation.extension) throw new ValidationError("This recording cannot be added. Please choose a supported file within the size limit.", validation.errors.map((message) => ({ path: "file", message })));
    await ensurePrivateBucket(service);
    const mediaId = crypto.randomUUID();
    const details = attachmentDetails(target.type, mediaType as "audio"|"video");
    const storagePath = buildMediaStoragePath({ area: details.area, ownerId: user.id, resourceId: target.id, mediaId, extension: validation.extension });
    const token = randomToken();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const asset = await service.from("media_assets").insert({
      id: mediaId, owner_user_id: user.id, media_type: mediaType, purpose: details.purpose,
      storage_bucket: BUCKET, storage_path: storagePath, original_filename: fileName,
      mime_type: mimeType, file_extension: validation.extension, file_size_bytes: sizeBytes,
      processing_status: "upload_pending", moderation_status: "pending", privacy_status: "private",
      expires_at: expiresAt, owner_consent_confirmed: true, third_party_consent_confirmed: true,
      consent_recorded_at: new Date().toISOString(),
      metadata: { context_type: target.type, context_id: target.id, upload_source: "message_studio" },
    });
    if (asset.error) throw new Error("Your recording could not be prepared for upload.");
    const session = await service.from("media_upload_sessions").insert({
      media_id: mediaId, owner_user_id: user.id, upload_token_hash: await sha256(token),
      expected_mime_type: mimeType, expected_file_size_bytes: sizeBytes, status: "created", expires_at: expiresAt,
    });
    if (session.error) {
      await service.from("media_assets").delete().eq("id", mediaId).eq("owner_user_id", user.id);
      throw new Error("Your recording could not be prepared for upload.");
    }
    const signed = await service.storage.from(BUCKET).createSignedUploadUrl(storagePath);
    if (signed.error || !signed.data?.token) {
      await service.from("media_upload_sessions").update({ status: "failed", failure_reason: "signed_upload_unavailable" }).eq("media_id", mediaId);
      await service.from("media_assets").update({ processing_status: "failed" }).eq("id", mediaId);
      throw new Error("Secure media upload is temporarily unavailable.");
    }
    return createdResponse({ media_id: mediaId, bucket: BUCKET, path: storagePath, upload_token: signed.data.token,
      confirmation_token: token, expires_at: expiresAt, max_bytes: mediaType === "audio" ? 25*1024*1024 : 100*1024*1024 },
      "Your recording is ready to be added.", { requestId: context.requestId });
  }

  if (action === "complete") {
    const mediaId = typeof body.media_id === "string" ? body.media_id : "";
    const confirmationToken = typeof body.confirmation_token === "string" ? body.confirmation_token : "";
    if (!UUID.test(mediaId) || !/^[a-f0-9]{64}$/i.test(confirmationToken)) throw new ValidationError("The recording upload could not be confirmed.", [{ path: "media_id", message: "A valid upload reference is required." }]);
    const assetResult = await service.from("media_assets")
      .select("id,owner_user_id,media_type,purpose,storage_bucket,storage_path,file_size_bytes,metadata,processing_status")
      .eq("id", mediaId).eq("owner_user_id", user.id).maybeSingle();
    const asset = assetResult.data;
    if (assetResult.error || !asset || asset.storage_bucket !== BUCKET || asset.processing_status !== "upload_pending") {
      return jsonResponse({ success: false, message: "This recording upload is no longer available." }, { status: 404, requestId: context.requestId });
    }
    const target = contextInput({ context_type: asset.metadata?.context_type, context_id: asset.metadata?.context_id });
    await assertContextAccess(service, user.id, target);
    const sessionResult = await service.from("media_upload_sessions")
      .select("id,upload_token_hash,expected_file_size_bytes,expected_mime_type,status,expires_at")
      .eq("media_id", mediaId).eq("owner_user_id", user.id).maybeSingle();
    const session = sessionResult.data;
    if (sessionResult.error || !session || session.status !== "created" || Date.parse(session.expires_at) <= Date.now() ||
        await sha256(confirmationToken) !== session.upload_token_hash) {
      return jsonResponse({ success: false, message: "This recording upload has expired. Please try again." }, { status: 410, requestId: context.requestId });
    }
    const separator = asset.storage_path.lastIndexOf("/");
    const listed = await service.storage.from(BUCKET).list(asset.storage_path.slice(0, separator), { search: asset.storage_path.slice(separator+1), limit: 10 });
    if (listed.error) throw new Error("Your recording upload could not be verified.");
    const name = asset.storage_path.slice(separator+1);
    const object = listed.data.find((entry) => entry.name === name);
    const actualSize = Number(object?.metadata?.size ?? object?.metadata?.contentLength ?? 0);
    const actualMimeType = String(object?.metadata?.mimetype ?? object?.metadata?.contentType ?? "").toLowerCase();
    if (!object || actualSize !== Number(session.expected_file_size_bytes) || (actualMimeType && actualMimeType !== session.expected_mime_type)) {
      throw new ValidationError("The recording did not upload completely. Please try again.", [{ path: "file", message: "The uploaded file could not be verified." }]);
    }
    const details = attachmentDetails(target.type, asset.media_type);
    const attached = await service.from("media_attachments").insert({
      media_id: mediaId, context_type: target.type, context_id: target.id,
      attachment_role: details.role, created_by: user.id, metadata: {},
    });
    if (attached.error) {
      if (attached.error.code === "23505") throw new ValidationError("A recording of this type has already been added.", [{ path: "media", message: "Only one recording of each type can be attached to this gift." }]);
      throw new Error("Your recording was uploaded but could not be attached. Please contact Rewario Support.");
    }
    const assetUpdate = await service.from("media_assets").update({ processing_status: "uploaded" }).eq("id", mediaId).eq("owner_user_id", user.id);
    if (assetUpdate.error) {
      await service.from("media_attachments").update({ is_active: false, detached_at: new Date().toISOString() }).eq("media_id", mediaId).eq("created_by", user.id);
      throw new Error("Your recording could not be finalised. Please try again.");
    }
    const sessionUpdate = await service.from("media_upload_sessions").update({ status: "completed", actual_file_size_bytes: actualSize, completed_at: new Date().toISOString() }).eq("id", session.id).eq("status", "created");
    if (sessionUpdate.error) {
      await service.from("media_attachments").update({ is_active: false, detached_at: new Date().toISOString() }).eq("media_id", mediaId).eq("created_by", user.id);
      await service.from("media_assets").update({ processing_status: "upload_pending" }).eq("id", mediaId).eq("owner_user_id", user.id);
      throw new Error("Your recording could not be finalised. Please try again.");
    }
    return jsonResponse({ success: true, message: "Your recording has been added.", data: { media_id: mediaId, media_type: asset.media_type, status: "uploaded" }, requestId: context.requestId }, { status: 200, requestId: context.requestId });
  }
  throw new ValidationError("Choose a valid media action.", [{ path: "action", message: "Action must be create or complete." }]);
}, { functionName: "upload-service-media", allowedMethods: ["POST"] });
Deno.serve(handler);
