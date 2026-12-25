import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { jsonResponse, notFoundResponse, successResponse } from "../_shared/response.ts";
import {
  clampPortraitSignedUrlTtl,
  isPortraitAssetEligible,
  isPortraitContextEligible,
  type PortraitContextState,
  type PortraitRenderPurpose,
} from "../_shared/recipient-portrait-access.ts";

const BUCKET = "rewario-recipient-portraits-private";
const WORKER = "rewario-card-renderer";
const URL_TTL_SECONDS = clampPortraitSignedUrlTtl(45);
const POLICY: RateLimitPolicy = { name: "recipient-portrait-render-access", limit: 120, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PURPOSES = new Set<PortraitRenderPurpose>([
  "digital_card_preview", "digital_card_render",
  "physical_card_preview", "physical_print_proof",
]);

async function secretMatches(supplied: string, expected: string): Promise<boolean> {
  if (supplied.length < 32 || expected.length < 32) return false;
  const encoder = new TextEncoder();
  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(leftDigest), right = new Uint8Array(rightDigest);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

const handler = createEdgeHandler(async (request, context) => {
  const expected = Deno.env.get("RECIPIENT_PORTRAIT_RENDERER_SECRET")?.trim() ?? "";
  const supplied = request.headers.get("x-rewario-portrait-renderer")?.trim() ?? "";
  if (!await secretMatches(supplied, expected)) {
    return jsonResponse({ success: false, message: "Not authorised." }, { status: 401, requestId: context.requestId });
  }

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: WORKER + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const body = await parseJsonRequest(request, 2048);
  if (!body || Object.keys(body).some((key) => !["media_id", "context_type", "context_id", "access_purpose"].includes(key)) ||
      typeof body.media_id !== "string" || !UUID.test(body.media_id) ||
      typeof body.context_id !== "string" || !UUID.test(body.context_id) ||
      (body.context_type !== "digital_gift" && body.context_type !== "physical_surprise") ||
      typeof body.access_purpose !== "string" || !PURPOSES.has(body.access_purpose as PortraitRenderPurpose)) {
    throw new ValidationError("The portrait render request is invalid.", [
      { path: "request", message: "Provide a valid portrait, gift/order and supported render purpose." },
    ]);
  }

  const mediaId = body.media_id;
  const contextId = body.context_id;
  const contextType = body.context_type as "digital_gift" | "physical_surprise";
  const purpose = body.access_purpose as PortraitRenderPurpose;

  async function record(result: "issued" | "blocked" | "failed", reasonCode: string, expiresAt: string | null = null) {
    const saved = await service.from("recipient_portrait_access_events").insert({
      media_id: mediaId,
      context_type: contextType,
      context_id: contextId,
      access_purpose: purpose,
      result,
      reason_code: reasonCode,
      worker_identity: WORKER,
      request_id: context.requestId,
      signed_url_expires_at: expiresAt,
    });
    if (saved.error) throw new Error("Portrait access could not be audited.");
  }

  async function deny(reasonCode: string) {
    await record("blocked", reasonCode);
    return notFoundResponse("This recipient photo is not available to the card renderer.", { requestId: context.requestId });
  }

  const assetResult = await service.from("media_assets")
    .select("id,owner_user_id,purpose,processing_status,moderation_status,privacy_status,mime_type,storage_bucket,storage_path,metadata")
    .eq("id", mediaId)
    .maybeSingle();
  const asset = assetResult.data;
  if (assetResult.error) throw new Error("Portrait eligibility could not be checked.");
  if (!asset) return await deny("media_not_found");

  const attachmentResult = await service.from("media_attachments")
    .select("id,created_by,context_type,context_id,attachment_role,is_active,metadata")
    .eq("media_id", mediaId)
    .eq("context_type", contextType)
    .eq("context_id", contextId)
    .eq("attachment_role", "recipient_portrait")
    .eq("is_active", true)
    .maybeSingle();
  const attachment = attachmentResult.data;
  if (attachmentResult.error) throw new Error("Portrait attachment could not be checked.");
  if (!attachment) return await deny("active_attachment_missing");

  const metadataContextMatches = asset.metadata?.context_type === contextType &&
    asset.metadata?.context_id === contextId;
  if (!metadataContextMatches || attachment.created_by !== asset.owner_user_id) {
    return await deny("portrait_context_mismatch");
  }

  let contextState: PortraitContextState;
  if (contextType === "digital_gift") {
    const gift = await service.from("digital_gifts")
      .select("id,sender_user_id,status")
      .eq("id", contextId)
      .maybeSingle();
    if (gift.error) throw new Error("Gift eligibility could not be checked.");
    if (!gift.data || gift.data.sender_user_id !== asset.owner_user_id) return await deny("gift_owner_mismatch");
    contextState = { contextType, giftStatus: gift.data.status };
  } else {
    const order = await service.from("surprise_orders")
      .select("id,sender_user_id,order_status,payment_status,includes_physical_card")
      .eq("id", contextId)
      .maybeSingle();
    if (order.error) throw new Error("Card order eligibility could not be checked.");
    if (!order.data || order.data.sender_user_id !== asset.owner_user_id) return await deny("order_owner_mismatch");
    contextState = {
      contextType,
      orderStatus: order.data.order_status,
      paymentStatus: order.data.payment_status,
      includesPhysicalCard: order.data.includes_physical_card,
    };
  }

  if (!isPortraitContextEligible(purpose, contextState)) return await deny("context_state_not_eligible");

  const eligible = isPortraitAssetEligible({
    purpose: asset.purpose,
    processingStatus: asset.processing_status,
    moderationStatus: asset.moderation_status,
    privacyStatus: asset.privacy_status,
    mimeType: asset.mime_type,
    storageBucket: asset.storage_bucket,
    storagePath: asset.storage_path,
    sanitisationState: asset.metadata?.sanitisation_state,
  }, BUCKET);
  if (!eligible) return await deny("portrait_not_approved_or_sanitised");

  const signed = await service.storage.from(BUCKET).createSignedUrl(asset.storage_path, URL_TTL_SECONDS);
  if (signed.error || !signed.data?.signedUrl) {
    await record("failed", "signed_url_creation_failed");
    throw new Error("A temporary portrait rendering link could not be created.");
  }
  const expiresAt = new Date(Date.now() + URL_TTL_SECONDS * 1000).toISOString();
  await record("issued", "approved_private_portrait", expiresAt);

  return successResponse({
    media_id: mediaId,
    context_type: contextType,
    context_id: contextId,
    access_purpose: purpose,
    mime_type: "image/webp",
    presentation_style: attachment.metadata?.presentation_style === "circle" ||
        attachment.metadata?.presentation_style === "editorial"
      ? attachment.metadata.presentation_style : "framed",
    signed_url: signed.data.signedUrl,
    expires_at: expiresAt,
    expires_in_seconds: URL_TTL_SECONDS,
    cache_control: "no-store",
  }, "Approved portrait access issued to the trusted renderer.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "issue-recipient-portrait-render-access", allowedMethods: ["POST"] });

Deno.serve(handler);
