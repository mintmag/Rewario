import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex, generateSecureUrlToken } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "verify-service-media-otp", limit: 8, windowSeconds: 900 };
const GRANT_SECONDS = 15 * 60;

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 2048);
  const challengeId = typeof body.challenge_id === "string" ? body.challenge_id.trim() : "";
  const otp = typeof body.code === "string" ? body.code.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(challengeId) || !/^\d{6}$/.test(otp)) {
    throw new ValidationError("Enter the six-digit verification code sent to the recipient phone.", [
      { path: "challenge_id", message: "A valid verification session is required." },
      { path: "code", message: "Enter the six-digit code." },
    ]);
  }

  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({ policy: POLICY, identifier: getRequestIpIdentifier(request) + ":verify", store: limiter });

  const pepper = Deno.env.get("MEDIA_RECIPIENT_OTP_PEPPER")?.trim() ?? "";
  if (new TextEncoder().encode(pepper).length < 32) throw new Error("Recipient verification is not configured.");
  const otpHash = await sha256Hex(pepper + ":" + challengeId + ":" + otp);
  const consumed = await service.rpc("consume_service_media_verification_challenge", {
    p_challenge_id: challengeId,
    p_otp_hash: otpHash,
  });
  if (consumed.error) throw new Error("The verification could not be completed.");
  const row = Array.isArray(consumed.data) ? consumed.data[0] : consumed.data;
  if (!row || row.verified !== true ||
      !["physical_surprise", "corporate_gift"].includes(row.context_type) ||
      typeof row.context_id !== "string" || typeof row.recipient_contact_hash !== "string") {
    return notFoundResponse("The verification code is incorrect, expired or already used.", { requestId: context.requestId });
  }

  if (row.context_type === "physical_surprise") {
    const order = await service.from("surprise_orders")
      .select("id,order_type,order_status,payment_status,recipient_phone")
      .eq("id", row.context_id).maybeSingle();
    if (order.error || !order.data || order.data.order_type !== "card_only" ||
        order.data.payment_status !== "paid" || order.data.order_status !== "delivered") {
      return notFoundResponse("This gift is not currently available for media playback.", { requestId: context.requestId });
    }
    const currentContactHash = await sha256Hex(pepper + ":contact:" + (order.data.recipient_phone ?? "").replace(/[^0-9]/g, "").replace(/^0/, "234"));
    if (currentContactHash !== row.recipient_contact_hash) return notFoundResponse("Recipient details have changed. Request a new verification code.", { requestId: context.requestId });
  } else {
    const item = await service.from("corporate_gift_batch_items")
      .select("id,batch_id,campaign_recipient_id,item_status")
      .eq("id", row.context_id).maybeSingle();
    if (item.error || !item.data || !["sent", "delivered", "completed"].includes(item.data.item_status)) {
      return notFoundResponse("This gift is not currently available for media playback.", { requestId: context.requestId });
    }
    const [batch, recipient] = await Promise.all([
      service.from("corporate_gift_batches").select("id,campaign_id,batch_status").eq("id", item.data.batch_id).maybeSingle(),
      service.from("corporate_campaign_recipients").select("id,campaign_id,recipient_status,recipient_phone").eq("id", item.data.campaign_recipient_id).maybeSingle(),
    ]);
    if (batch.error || !batch.data || ["cancelled", "failed"].includes(batch.data.batch_status) ||
        recipient.error || !recipient.data ||
        !["sent", "delivered", "opened", "redeemed", "completed"].includes(recipient.data.recipient_status)) {
      return notFoundResponse("This gift is not currently available for media playback.", { requestId: context.requestId });
    }
    const currentPhone = (recipient.data.recipient_phone ?? "").replace(/[^0-9]/g, "").replace(/^0/, "234");
    const currentContactHash = await sha256Hex(pepper + ":contact:" + currentPhone);
    if (currentContactHash !== row.recipient_contact_hash) return notFoundResponse("Recipient details have changed. Request a new verification code.", { requestId: context.requestId });
    if (recipient.data.campaign_id !== batch.data.campaign_id) {
      return notFoundResponse("This gift is not currently available for media playback.", { requestId: context.requestId });
    }
    const campaign = await service.from("corporate_gifting_campaigns").select("id,campaign_status").eq("id", batch.data.campaign_id).maybeSingle();
    if (campaign.error || !campaign.data || ["cancelled", "failed", "rejected"].includes(campaign.data.campaign_status)) {
      return notFoundResponse("This gift is not currently available for media playback.", { requestId: context.requestId });
    }
  }

  const accessToken = generateSecureUrlToken(32);
  const tokenHash = await sha256Hex(accessToken);
  const expiresAt = new Date(Date.now() + GRANT_SECONDS * 1000).toISOString();
  const grant = await service.from("media_access_grants").insert({
    context_type: row.context_type,
    context_id: row.context_id,
    token_hash: tokenHash,
    access_purpose: "recipient_playback",
    expires_at: expiresAt,
    max_uses: 30,
    use_count: 0,
    metadata: { issued_by: "recipient_phone_verification", challenge_id: challengeId },
  }).select("id").single();
  if (grant.error || !grant.data) throw new Error("Secure media access could not be created.");

  return successResponse({
    access_token: accessToken,
    access_expires_at: expiresAt,
    playback_endpoint: "recipient-service-media",
  }, "Your gift has been verified. You can now play its voice or video message.", { requestId: context.requestId });
}, { functionName: "verify-service-media-access", allowedMethods: ["POST"] });

Deno.serve(handler);
