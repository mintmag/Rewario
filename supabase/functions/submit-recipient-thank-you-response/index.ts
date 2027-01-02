import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { resolveRecipientThankYouContext, normaliseRecipientThankYouText } from "../_shared/recipient-thank-you.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse } from "../_shared/response.ts";

const IP_POLICY: RateLimitPolicy = { name: "recipient-thank-you-ip", limit: 8, windowSeconds: 900 };
const CODE_POLICY: RateLimitPolicy = { name: "recipient-thank-you-code", limit: 3, windowSeconds: 3600 };

const handler = createEdgeHandler(async (request) => {
  const body = await parseJsonRequest(request, 8192);
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  const ip = getRequestIpIdentifier(request);
  await requireRateLimit({ policy: IP_POLICY, identifier: ip, store: limiter });

  const giftCode = typeof body.gift_code === "string" ? body.gift_code.trim().toUpperCase() : "";
  await requireRateLimit({ policy: CODE_POLICY, identifier: ip + ":code:" + giftCode, store: limiter });

  const context = await resolveRecipientThankYouContext(service, giftCode);
  if (!context) return notFoundResponse();
  if (!context.isEligible) {
    throw new ValidationError("This gift is not yet eligible for a thank-you response.", [
      { path: "gift_code", message: "The digital gift must be revealed or the Surprise must be delivered first." },
    ]);
  }
  if (!context.isWithinWindow) {
    throw new ValidationError("The thank-you response window has closed.", [
      { path: "gift_code", message: "The sender's private thank-you window has expired." },
    ]);
  }

  const messageText = normaliseRecipientThankYouText(body.message_text, context.policy.maxTextChars);
  const mediaId = typeof body.media_id === "string" ? body.media_id.trim() : "";
  let mediaAsset: Record<string, unknown> | null = null;
  let mediaType: "audio" | "video" | null = null;
  let responseType: "text" | "audio" | "video" = "text";

  if (mediaId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mediaId)) {
      throw new ValidationError("The voice or video attachment is invalid.", [{ path: "media_id", message: "A valid private media reference is required." }]);
    }
    const assetResult = await service.from("media_assets")
      .select("id,owner_user_id,purpose,media_type,moderation_status,processing_status")
      .eq("id", mediaId)
      .eq("owner_user_id", context.senderUserId)
      .maybeSingle();
    if (assetResult.error || !assetResult.data) {
      throw new ValidationError("The voice or video attachment is unavailable.", [{ path: "media_id", message: "Upload the response media again." }]);
    }
    mediaAsset = assetResult.data as Record<string, unknown>;
    const purpose = String(mediaAsset.purpose ?? "");
    if (purpose === "recipient_thank_you_audio" && context.policy.allowVoice) {
      mediaType = "audio";
      responseType = "audio";
    } else if (purpose === "recipient_thank_you_video" && context.policy.allowVideo) {
      mediaType = "video";
      responseType = "video";
    } else {
      throw new ValidationError("This response type is not enabled.", [{ path: "media_id", message: "Choose an enabled voice or video response." }]);
    }
    const attachmentResult = await service.from("media_attachments")
      .select("id")
      .eq("context_type", context.contextType)
      .eq("context_id", context.contextId)
      .eq("media_asset_id", mediaId)
      .eq("attachment_role", "recipient_thank_you_media")
      .eq("is_active", true)
      .maybeSingle();
    if (attachmentResult.error || !attachmentResult.data) {
      throw new ValidationError("The voice or video attachment is not linked to this gift.", [{ path: "media_id", message: "Upload the response media for this exact gift." }]);
    }
  } else if (!context.policy.allowText) {
    throw new ValidationError("Text thank-you responses are currently unavailable.", [{ path: "message_text", message: "Choose another enabled response type." }]);
  }

  if (!messageText && !mediaId) {
    throw new ValidationError("Add a short message or attach a voice/video response.", [
      { path: "message_text", message: "A thank-you response cannot be empty." },
    ]);
  }

  const payload = {
    gift_id: context.contextType === "digital_gift" ? context.contextId : null,
    surprise_order_id: context.contextType === "physical_surprise" ? context.contextId : null,
    sender_user_id: context.senderUserId,
    recipient_display_name: context.recipientDisplayName,
    response_type: responseType,
    message_text: messageText,
    media_asset_id: mediaId || null,
    media_type: mediaType,
    response_window_ends_at: context.responseWindowEndsAt,
    status: "submitted",
  };

  const insertResult = await service.from("recipient_thank_you_responses").insert(payload).select("id").single();
  if (insertResult.error) {
    if (insertResult.error.code === "23505") {
      throw new ValidationError("A thank-you response has already been sent for this gift.", [
        { path: "gift_code", message: "Only one private thank-you response is allowed per gift." },
      ]);
    }
    throw new Error("The private thank-you response could not be saved.");
  }

  return successResponse({
    submitted: true,
    response_type: responseType,
    media_review_status: mediaAsset ? String(mediaAsset.moderation_status ?? "pending") : null,
  });
});

Deno.serve(handler);
