import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex, generateSecureUrlToken } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse } from "../_shared/response.ts";
import { createTermiiSmsAdapter } from "../_shared/notification-providers/termii.ts";

const POLICY: RateLimitPolicy = { name: "service-media-recipient-otp-ip", limit: 5, windowSeconds: 900 };
const RECIPIENT_POLICY: RateLimitPolicy = { name: "service-media-recipient-otp-destination", limit: 3, windowSeconds: 900 };
const OTP_TTL_SECONDS = 300;

function env(name: string): string {
  const value = Deno.env.get(name)?.trim() ?? "";
  if (!value) throw new Error("Recipient verification is not configured.");
  return value;
}
function normalisePhone(value: string): string {
  let digits = value.replace(/[^0-9]/g, "");
  if (digits.startsWith("0")) digits = "234" + digits.slice(1);
  if (digits.startsWith("234")) return digits;
  return digits;
}
function randomOtp(): string {
  const bytes = crypto.getRandomValues(new Uint32Array(1));
  return String(bytes[0] % 1_000_000).padStart(6, "0");
}

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 2048);
  const type = body.context_type === "physical_surprise" || body.context_type === "corporate_gift" ? body.context_type : "";
  const reference = typeof body.context_reference === "string" ? body.context_reference.trim() : "";
  if (!type || !reference || reference.length > 120) {
    throw new ValidationError("Enter the reference for your delivered gift.", [
      { path: "context_type", message: "A valid gift type is required." },
      { path: "context_reference", message: "A valid gift reference is required." },
    ]);
  }

  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({ policy: POLICY, identifier: getRequestIpIdentifier(request) + ":otp", store: limiter });

  let contextId = "";
  let recipientPhone = "";
  if (type === "physical_surprise") {
    const order = await service.from("surprise_orders")
      .select("id,order_type,order_status,payment_status,recipient_phone")
      .eq("order_reference", reference.toUpperCase())
      .maybeSingle();
    if (order.error || !order.data || order.data.order_type !== "card_only" ||
        order.data.payment_status !== "paid" || order.data.order_status !== "delivered") {
      return notFoundResponse("This gift is not ready for recipient access.", { requestId: context.requestId });
    }
    contextId = order.data.id;
    recipientPhone = order.data.recipient_phone;
  } else {
    if (!/^[0-9a-f-]{36}$/i.test(reference)) throw new ValidationError("Enter a valid gift reference.");
    const item = await service.from("corporate_gift_batch_items")
      .select("id,batch_id,campaign_recipient_id,item_status")
      .eq("id", reference)
      .maybeSingle();
    if (item.error || !item.data || !["sent", "delivered", "completed"].includes(item.data.item_status)) {
      return notFoundResponse("This gift is not ready for recipient access.", { requestId: context.requestId });
    }
    const [batch, recipient] = await Promise.all([
      service.from("corporate_gift_batches").select("id,campaign_id,batch_status").eq("id", item.data.batch_id).maybeSingle(),
      service.from("corporate_campaign_recipients").select("id,campaign_id,recipient_phone,recipient_status").eq("id", item.data.campaign_recipient_id).maybeSingle(),
    ]);
    if (batch.error || !batch.data || ["cancelled", "failed"].includes(batch.data.batch_status) ||
        recipient.error || !recipient.data || !recipient.data.recipient_phone ||
        recipient.data.campaign_id !== batch.data.campaign_id ||
        !["sent", "delivered", "opened", "redeemed", "completed"].includes(recipient.data.recipient_status)) {
      return notFoundResponse("This gift is not ready for recipient access.", { requestId: context.requestId });
    }
    const campaign = await service.from("corporate_gifting_campaigns")
      .select("id,campaign_status")
      .eq("id", batch.data.campaign_id)
      .maybeSingle();
    if (campaign.error || !campaign.data || ["cancelled", "failed", "rejected"].includes(campaign.data.campaign_status)) {
      return notFoundResponse("This gift is not ready for recipient access.", { requestId: context.requestId });
    }
    contextId = item.data.id;
    recipientPhone = recipient.data.recipient_phone;
  }

  if (!recipientPhone || !/^\+?[0-9 ()-]{8,24}$/.test(recipientPhone)) {
    throw new Error("The recipient contact cannot be verified.");
  }

  const pepper = env("MEDIA_RECIPIENT_OTP_PEPPER");
  if (new TextEncoder().encode(pepper).length < 32) throw new Error("Recipient verification is not configured.");
  const otp = randomOtp();
  const challengeId = crypto.randomUUID();
  const otpHash = await sha256Hex(pepper + ":" + challengeId + ":" + otp);
  const contactHash = await sha256Hex(pepper + ":contact:" + normalisePhone(recipientPhone));
  await requireRateLimit({ policy: RECIPIENT_POLICY, identifier: contactHash, store: limiter });
  const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString();

  const invalidated = await service.from("service_media_verification_challenges")
    .update({ consumed_at: new Date().toISOString() })
    .eq("context_type", type)
    .eq("context_id", contextId)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString());
  if (invalidated.error) throw new Error("A new verification code could not be prepared.");

  const inserted = await service.from("service_media_verification_challenges").insert({
    id: challengeId,
    context_type: type,
    context_id: contextId,
    recipient_contact_hash: contactHash,
    otp_hash: otpHash,
    expires_at: expiresAt,
    delivery_status: "pending",
  });
  if (inserted.error) throw new Error("A verification code could not be prepared.");

  const route = await service.from("notification_provider_configs")
    .select("id,provider_id,secret_reference,sender_identifier,configuration")
    .eq("country_code", "NG").eq("channel", "sms")
    .eq("environment", "production").eq("is_active", true).eq("is_primary", true)
    .maybeSingle();
  if (route.error || !route.data || route.data.secret_reference !== "TERMII_API_KEY" ||
      route.data.sender_identifier !== "TERMII_SENDER_ID") {
    await service.from("service_media_verification_challenges").update({ delivery_status: "failed" }).eq("id", challengeId);
    throw new Error("Recipient verification messages are not currently available.");
  }
  const provider = await service.from("notification_providers")
    .select("provider_code,is_active,is_test_mode")
    .eq("id", route.data.provider_id).maybeSingle();
  const config = route.data.configuration ?? {};
  if (provider.error || !provider.data || provider.data.provider_code !== "termii" ||
      provider.data.is_active !== true || provider.data.is_test_mode !== false ||
      config.from_secret_name !== "TERMII_FROM" || config.api_base_url !== "https://api.ng.termii.com") {
    await service.from("service_media_verification_challenges").update({ delivery_status: "failed" }).eq("id", challengeId);
    throw new Error("Recipient verification messages are not currently available.");
  }

  try {
    const adapter = createTermiiSmsAdapter({
      apiKey: env("TERMII_API_KEY"),
      senderId: env("TERMII_SENDER_ID"),
      from: env("TERMII_FROM"),
      apiBaseUrl: "https://api.ng.termii.com",
    });
    await adapter.send({
      to: "+" + normalisePhone(recipientPhone),
      message: "Your Rewario verification code is " + otp + ". It expires in 5 minutes. Do not share this code.",
    });
    const marked = await service.from("service_media_verification_challenges")
      .update({ delivery_status: "sent" }).eq("id", challengeId).eq("delivery_status", "pending");
    if (marked.error) throw new Error("Verification delivery could not be recorded.");
  } catch {
    await service.from("service_media_verification_challenges").update({ delivery_status: "failed" }).eq("id", challengeId);
    throw new Error("The verification code could not be sent. Please try again later.");
  }

  return successResponse({
    challenge_id: challengeId,
    expires_in_seconds: OTP_TTL_SECONDS,
    destination_hint: "the phone number provided for this gift",
  }, "A verification code has been sent to the recipient phone number.", { requestId: context.requestId });
}, { functionName: "request-service-media-access", allowedMethods: ["POST"] });

Deno.serve(handler);
