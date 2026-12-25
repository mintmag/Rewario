import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse } from "../_shared/response.ts";

const IP_POLICY: RateLimitPolicy = { name: "recipient-gift-media-ip", limit: 30, windowSeconds: 900 };
const GIFT_POLICY: RateLimitPolicy = { name: "recipient-gift-media-reference", limit: 12, windowSeconds: 900 };
const BUCKET = "rewario-gift-media-private";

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

  return successResponse({ media }, media.length
    ? "Your voice and video messages are ready."
    : "Your gift has no playable voice or video messages yet.", { requestId: context.requestId });
}, {
  functionName: "recipient-gift-media",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
