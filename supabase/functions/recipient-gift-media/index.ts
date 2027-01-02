import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse } from "../_shared/response.ts";
import { isPortraitAssetEligible, isPortraitContextEligible, clampPortraitSignedUrlTtl } from "../_shared/recipient-portrait-access.ts";

const IP_POLICY: RateLimitPolicy = { name: "recipient-gift-media-ip", limit: 30, windowSeconds: 900 };
const GIFT_POLICY: RateLimitPolicy = { name: "recipient-gift-media-reference", limit: 12, windowSeconds: 900 };
const BUCKET = "rewario-gift-media-private";
const PORTRAIT_BUCKET = "rewario-recipient-portraits-private";
const PORTRAIT_URL_TTL_SECONDS = clampPortraitSignedUrlTtl(60);

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 4096);
  const giftReference = typeof body.gift_reference === "string" ? body.gift_reference.trim().toUpperCase() : "";
  const accessToken = typeof body.access_token === "string" ? body.access_token.trim() : "";
  if (!/^RW[A-Z0-9]{8,98}$/.test(giftReference) || !/^[A-Za-z0-9_-]{32,256}$/.test(accessToken)) {
    throw new ValidationError("Open your gift again to view its voice or video message.", [
      { path: "gift_reference", message: "A valid gift reference is required." },
      { path: "access_token", message: "A valid reveal session is required." },
    ]);
  }

  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  const ip = getRequestIpIdentifier(request);
  await requireRateLimit({ policy: IP_POLICY, identifier: ip, store: limiter });
  await requireRateLimit({ policy: GIFT_POLICY, identifier: ip + ":gift:" + giftReference, store: limiter });

  const tokenHash = await sha256Hex(accessToken);
  const sessionResult = await service.from("gift_access_sessions")
    .select("id,gift_id,session_scope,session_status,expires_at")
    .eq("access_token_hash", tokenHash)
    .eq("session_scope", "reveal")
    .eq("session_status", "active")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  const session = sessionResult.data;
  if (sessionResult.error || !session) {
    return notFoundResponse("Your gift session has expired. Enter the reveal PIN again to open your gift.", { requestId: context.requestId });
  }

  const giftResult = await service.from("digital_gifts")
    .select("id,gift_reference,status,sender_user_id")
    .eq("id", session.gift_id)
    .eq("gift_reference", giftReference)
    .maybeSingle();
  if (giftResult.error || !giftResult.data ||
      !["opened", "partially_redeemed", "redeemed"].includes(giftResult.data.status)) {
    return notFoundResponse("The gift is not available for media playback.", { requestId: context.requestId });
  }

  const attachmentsResult = await service.from("media_attachments")
    .select("media_id,attachment_role")
    .eq("context_type", "digital_gift")
    .eq("context_id", giftResult.data.id)
    .eq("is_active", true);
  if (attachmentsResult.error) throw new Error("Your gift messages could not be loaded.");
  const attachments = attachmentsResult.data ?? [];
  if (attachments.length === 0) {
    return successResponse({ media: [] }, "There are no voice or video messages on this gift.", { requestId: context.requestId });
  }

  const mediaIds = attachments.map((item) => item.media_id);
  const attachmentRoles = new Map(attachments.map((item) => [item.media_id, item.attachment_role]));
  const assetsResult = await service.from("media_assets")
    .select("id,owner_user_id,purpose,media_type,mime_type,storage_bucket,storage_path,processing_status,moderation_status,privacy_status,duration_ms")
    .in("id", mediaIds)
    .eq("storage_bucket", BUCKET)
    .eq("privacy_status", "private");
  if (assetsResult.error) throw new Error("Your gift messages could not be loaded.");

  const media = [];
  for (const asset of assetsResult.data ?? []) {
    const expectedRole = asset.media_type === "audio" ? "sender_voice_greeting" : "sender_video_greeting";
    if (asset.owner_user_id !== giftResult.data.sender_user_id ||
        attachmentRoles.get(asset.id) !== expectedRole ||
        !["sender_voice_greeting", "sender_video_greeting"].includes(asset.purpose) ||
        !["audio", "video"].includes(asset.media_type) ||
        !["uploaded", "ready"].includes(asset.processing_status) ||
        ["flagged", "rejected"].includes(asset.moderation_status) ||
        !asset.storage_path || asset.storage_path.startsWith("http")) continue;

    const signed = await service.storage.from(BUCKET).createSignedUrl(asset.storage_path, 600);
    if (signed.error || !signed.data?.signedUrl) continue;

    const event = await service.from("media_access_events").insert({
      media_id: asset.id,
      action: "playback",
      result: "success",
      event_metadata: { session_scope: "reveal", gift_id: giftResult.data.id },
    });
    if (event.error) throw new Error("Your gift messages could not be opened securely.");

    media.push({
      media_id: asset.id,
      media_type: asset.media_type,
      mime_type: asset.mime_type,
      signed_url: signed.data.signedUrl,
      expires_in_seconds: 600,
    });
  }

  let portrait: { signed_url: string; expires_in_seconds: number } | null = null;
  const portraitAttachmentResult = await service.from("media_attachments")
    .select("media_id,created_by")
    .eq("context_type", "digital_gift")
    .eq("context_id", giftResult.data.id)
    .eq("attachment_role", "recipient_portrait")
    .eq("is_active", true)
    .maybeSingle();
  if (portraitAttachmentResult.error) throw new Error("Your recipient portrait could not be checked.");

  if (portraitAttachmentResult.data) {
    const portraitId = portraitAttachmentResult.data.media_id;
    const portraitAssetResult = await service.from("media_assets")
      .select("id,owner_user_id,purpose,processing_status,moderation_status,privacy_status,mime_type,storage_bucket,storage_path,metadata")
      .eq("id", portraitId)
      .maybeSingle();
    if (portraitAssetResult.error) throw new Error("Your recipient portrait could not be checked.");
    const asset = portraitAssetResult.data;
    const contextEligible = isPortraitContextEligible("digital_card_render", {
      contextType: "digital_gift",
      giftStatus: giftResult.data.status,
    });
    const assetEligible = Boolean(asset && asset.owner_user_id === giftResult.data.sender_user_id &&
      portraitAttachmentResult.data.created_by === asset.owner_user_id &&
      asset.metadata?.context_type === "digital_gift" &&
      asset.metadata?.context_id === giftResult.data.id &&
      isPortraitAssetEligible({
        purpose: asset.purpose,
        processingStatus: asset.processing_status,
        moderationStatus: asset.moderation_status,
        privacyStatus: asset.privacy_status,
        mimeType: asset.mime_type,
        storageBucket: asset.storage_bucket,
        storagePath: asset.storage_path,
        sanitisationState: asset.metadata?.sanitisation_state,
      }, PORTRAIT_BUCKET));
    if (!contextEligible || !assetEligible || !asset?.storage_path) {
      const blocked = await service.from("recipient_portrait_access_events").insert({
        media_id: portraitId,
        context_type: "digital_gift",
        context_id: giftResult.data.id,
        access_purpose: "digital_card_render",
        result: "blocked",
        reason_code: "recipient_reveal_ineligible",
        worker_identity: "rewario-recipient-reveal",
        request_id: context.requestId,
      });
      if (blocked.error) throw new Error("Recipient portrait access could not be audited.");
    } else {
      const signed = await service.storage.from(PORTRAIT_BUCKET).createSignedUrl(
        asset.storage_path, PORTRAIT_URL_TTL_SECONDS,
      );
      if (signed.error || !signed.data?.signedUrl) {
        const failed = await service.from("recipient_portrait_access_events").insert({
          media_id: portraitId,
          context_type: "digital_gift",
          context_id: giftResult.data.id,
          access_purpose: "digital_card_render",
          result: "failed",
          reason_code: "recipient_reveal_signing_failed",
          worker_identity: "rewario-recipient-reveal",
          request_id: context.requestId,
        });
        if (failed.error) throw new Error("Recipient portrait access could not be audited.");
      } else {
        const expiresAt = new Date(Date.now() + PORTRAIT_URL_TTL_SECONDS * 1000).toISOString();
        const issued = await service.from("recipient_portrait_access_events").insert({
          media_id: portraitId,
          context_type: "digital_gift",
          context_id: giftResult.data.id,
          access_purpose: "digital_card_render",
          result: "issued",
          reason_code: "recipient_reveal_authorised",
          worker_identity: "rewario-recipient-reveal",
          request_id: context.requestId,
          signed_url_expires_at: expiresAt,
        });
        if (issued.error) throw new Error("Recipient portrait access could not be audited.");
        portrait = { signed_url: signed.data.signedUrl, expires_in_seconds: PORTRAIT_URL_TTL_SECONDS };
      }
    }
  }

  return successResponse({ media, portrait }, media.length || portrait
    ? "Your card portrait and voice or video messages are ready."
    : "Your gift has no approved portrait, voice or video messages.", { requestId: context.requestId });
}, {
  functionName: "recipient-gift-media",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
