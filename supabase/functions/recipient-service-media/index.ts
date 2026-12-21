import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse } from "../_shared/response.ts";

const BUCKET = "rewario-gift-media-private";
const IP_POLICY: RateLimitPolicy = { name: "recipient-service-media-ip", limit: 20, windowSeconds: 900 };
const TOKEN_POLICY: RateLimitPolicy = { name: "recipient-service-media-token", limit: 8, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 2048);
  const token = typeof body.access_token === "string" ? body.access_token.trim() : "";
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) {
    throw new ValidationError("Open your gift using the access details provided to you.", [
      { path: "access_token", message: "A valid recipient access token is required." },
    ]);
  }

  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  const ip = getRequestIpIdentifier(request);
  const tokenHash = await sha256Hex(token);
  await requireRateLimit({ policy: IP_POLICY, identifier: ip, store: limiter });
  await requireRateLimit({ policy: TOKEN_POLICY, identifier: ip + ":media:" + tokenHash, store: limiter });

  const grantResult = await service.from("media_access_grants")
    .select("id,context_type,context_id,access_purpose,expires_at,max_uses,use_count,revoked_at")
    .eq("token_hash", tokenHash)
    .in("context_type", ["physical_surprise", "corporate_gift"])
    .in("access_purpose", ["recipient_playback", "physical_card_qr"])
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  const grant = grantResult.data;
  if (grantResult.error || !grant) {
    return notFoundResponse("This gift media access has expired or is no longer available. Please contact Rewario Support.", { requestId: context.requestId });
  }

  if (grant.context_type === "corporate_gift" && grant.access_purpose !== "recipient_playback") {
    return notFoundResponse("This gift media access is not available.", { requestId: context.requestId });
  }

  if (grant.context_type === "physical_surprise") {
    const order = await service.from("surprise_orders")
      .select("id,order_type,order_status,payment_status")
      .eq("id", grant.context_id)
      .maybeSingle();
    if (order.error || !order.data || order.data.order_type !== "card_only" ||
        order.data.payment_status !== "paid" || order.data.order_status !== "delivered") {
      return notFoundResponse("The physical card message is not available yet.", { requestId: context.requestId });
    }
  } else {
    const item = await service.from("corporate_gift_batch_items")
      .select("id,batch_id,campaign_recipient_id,item_status")
      .eq("id", grant.context_id)
      .maybeSingle();
    if (item.error || !item.data || !["sent", "delivered", "completed"].includes(item.data.item_status)) {
      return notFoundResponse("This corporate gift message is not available yet.", { requestId: context.requestId });
    }
    const [batch, recipient] = await Promise.all([
      service.from("corporate_gift_batches").select("id,campaign_id,batch_status").eq("id", item.data.batch_id).maybeSingle(),
      service.from("corporate_campaign_recipients").select("id,campaign_id,recipient_status").eq("id", item.data.campaign_recipient_id).maybeSingle(),
    ]);
    if (batch.error || !batch.data || ["cancelled", "failed"].includes(batch.data.batch_status) ||
        recipient.error || !recipient.data ||
        !["sent", "delivered", "opened", "redeemed", "completed"].includes(recipient.data.recipient_status)) {
      return notFoundResponse("This corporate gift message is not available yet.", { requestId: context.requestId });
    }
    if (recipient.data.campaign_id !== batch.data.campaign_id) {
      return notFoundResponse("This corporate gift message is not available yet.", { requestId: context.requestId });
    }
    const campaign = await service.from("corporate_gifting_campaigns").select("id,campaign_status").eq("id", batch.data.campaign_id).maybeSingle();
    if (campaign.error || !campaign.data || ["cancelled", "failed", "rejected"].includes(campaign.data.campaign_status)) {
      return notFoundResponse("This corporate gift message is not available yet.", { requestId: context.requestId });
    }
  }

  if (grant.max_uses !== null && Number(grant.use_count) >= Number(grant.max_uses)) {
    return notFoundResponse("This gift media access has reached its usage limit.", { requestId: context.requestId });
  }

  // Compare-and-set prevents concurrent requests from exceeding a finite grant limit.
  if (grant.max_uses !== null) {
    const consumed = await service.from("media_access_grants")
      .update({ use_count: Number(grant.use_count) + 1 })
      .eq("id", grant.id)
      .eq("use_count", grant.use_count)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .select("id")
      .maybeSingle();
    if (consumed.error || !consumed.data) {
      return notFoundResponse("This gift media access is no longer available. Please open the gift again.", { requestId: context.requestId });
    }
  }

  const attachments = await service.from("media_attachments")
    .select("media_id,attachment_role")
    .eq("context_type", grant.context_type)
    .eq("context_id", grant.context_id)
    .eq("is_active", true);
  if (attachments.error) throw new Error("The gift messages could not be loaded.");

  const mediaIds = (attachments.data ?? []).map((row) => row.media_id);
  if (!mediaIds.length) {
    return successResponse({ media: [] }, "There are no voice or video messages on this gift.", { requestId: context.requestId });
  }

  const assets = await service.from("media_assets")
    .select("id,owner_user_id,purpose,media_type,mime_type,storage_bucket,storage_path,processing_status,moderation_status,privacy_status,duration_ms")
    .in("id", mediaIds)
    .eq("storage_bucket", BUCKET)
    .eq("privacy_status", "private");
  if (assets.error) throw new Error("The gift messages could not be loaded.");

  const roles = new Map((attachments.data ?? []).map((row) => [row.media_id, row.attachment_role]));
  const media = [];
  for (const asset of assets.data ?? []) {
    const allowed = grant.context_type === "physical_surprise"
      ? (asset.media_type === "audio" && asset.purpose === "sender_voice_greeting" && roles.get(asset.id) === "card_audio") ||
        (asset.media_type === "video" && asset.purpose === "sender_video_greeting" && roles.get(asset.id) === "card_video")
      : asset.purpose === "corporate_greeting" &&
        ((asset.media_type === "audio" && roles.get(asset.id) === "corporate_audio_greeting") ||
         (asset.media_type === "video" && roles.get(asset.id) === "corporate_video_greeting"));
    if (!allowed || !["uploaded", "ready"].includes(asset.processing_status) ||
        ["flagged", "rejected"].includes(asset.moderation_status) ||
        !asset.storage_path || asset.storage_path.startsWith("http")) continue;

    const signed = await service.storage.from(BUCKET).createSignedUrl(asset.storage_path, 600);
    if (signed.error || !signed.data?.signedUrl) continue;
    const event = await service.from("media_access_events").insert({
      grant_id: grant.id,
      media_id: asset.id,
      action: "playback",
      result: "success",
      event_metadata: { context_type: grant.context_type, context_id: grant.context_id },
    });
    if (event.error) throw new Error("The gift messages could not be opened securely.");
    media.push({
      media_id: asset.id,
      media_type: asset.media_type,
      mime_type: asset.mime_type,
      duration_ms: asset.duration_ms,
      signed_url: signed.data.signedUrl,
      expires_in_seconds: 600,
    });
  }

  return successResponse({ media }, media.length
    ? "Your voice and video messages are ready."
    : "There are no playable voice or video messages on this gift yet.", { requestId: context.requestId });
}, { functionName: "recipient-service-media", allowedMethods: ["POST"] });

Deno.serve(handler);
