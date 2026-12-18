/**
 * Rewario — recipient gift notification worker.
 *
 * Separate from send-notification, which delivers sender credentials.
 * This worker sends recipient-facing, credential-free gift notices only.
 * It requires an internal secret, an explicit kill-switch, an active
 * production primary provider, current consent and a valid claim lease.
 */

import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import {
  createTermiiSmsAdapter,
} from "../_shared/notification-providers/termii.ts";
import {
  createMetaWhatsAppAdapter,
} from "../_shared/notification-providers/meta-whatsapp.ts";
import {
  createResendEmailAdapter,
} from "../_shared/notification-providers/resend.ts";
import {
  NotificationProviderError,
} from "../_shared/notification-providers/types.ts";

type Channel = "sms" | "whatsapp" | "email";
type ProviderCode = "termii" | "meta_whatsapp" | "resend";

interface RecipientJob {
  id: string;
  recipient_contact: string;
  contact_type: string;
  channel: Channel;
  purpose: string;
  category: string;
  content_metadata: Record<string, unknown>;
  digital_gift_id: string;
  country_code: string | null;
  idempotency_key: string;
  attempt_count: number;
  max_attempts: number;
  claim_token: string;
  expires_at: string | null;
}

interface GiftContext {
  id: string;
  gift_reference: string;
  recipient_name: string | null;
  sender_display_mode: "named" | "anonymous" | "company";
  sender_display_name: string | null;
  company_name: string | null;
  status: string;
}

interface ProviderRoute {
  id: string;
  provider_id: string;
  secret_reference: string | null;
  sender_identifier: string | null;
  sender_name: string | null;
  configuration: Record<string, unknown>;
  provider_code: ProviderCode;
  provider_active: boolean;
  provider_test_mode: boolean;
}

function env(name: string): string {
  const value = Deno.env.get(name)?.trim() ?? "";
  if (!value) throw new Error("Required worker configuration is missing.");
  return value;
}

function json(value: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

async function constantTimeMatch(left: string, right: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(left)),
    crypto.subtle.digest("SHA-256", encoder.encode(right)),
  ]);
  const aa = new Uint8Array(a);
  const bb = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < aa.length; i++) difference |= aa[i] ^ bb[i];
  return difference === 0;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes).map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function escapeHtml(value: string): string {
  const replacements: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (character) => replacements[character] ?? character);
}

function getProviderSecret(name: string): string {
  if (!/^[A-Z][A-Z0-9_]{2,80}$/.test(name)) {
    throw new Error("Provider secret reference is invalid.");
  }
  return env(name);
}

async function loadPrimaryRoute(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  channel: Channel,
  countryCode: string,
): Promise<ProviderRoute> {
  const configResult = await service.from("notification_provider_configs")
    .select("id,provider_id,secret_reference,sender_identifier,sender_name,configuration")
    .eq("country_code", countryCode)
    .eq("channel", channel)
    .eq("environment", "production")
    .eq("is_active", true)
    .eq("is_primary", true)
    .maybeSingle();

  if (configResult.error || !configResult.data) {
    throw new Error("No active primary production notification route exists.");
  }

  const providerResult = await service.from("notification_providers")
    .select("provider_code,is_active,is_test_mode")
    .eq("id", configResult.data.provider_id)
    .maybeSingle();

  if (
    providerResult.error ||
    !providerResult.data ||
    providerResult.data.is_active !== true ||
    providerResult.data.is_test_mode !== false
  ) {
    throw new Error("The configured notification provider is not active for production.");
  }

  const providerCode = providerResult.data.provider_code as ProviderCode;
  if (!["termii", "meta_whatsapp", "resend"].includes(providerCode)) {
    throw new Error("The configured notification provider is unsupported.");
  }

  return {
    ...configResult.data,
    provider_code: providerCode,
    provider_active: providerResult.data.is_active,
    provider_test_mode: providerResult.data.is_test_mode,
  } as ProviderRoute;
}

async function loadGift(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  job: RecipientJob,
): Promise<GiftContext> {
  const result = await service.from("digital_gifts")
    .select("id,gift_reference,recipient_name,sender_display_mode,sender_display_name,company_name,status")
    .eq("id", job.digital_gift_id)
    .maybeSingle();

  if (result.error || !result.data) throw new Error("Gift notification context is unavailable.");
  const gift = result.data as GiftContext;
  if (!["activated", "delivered", "scheduled", "opened", "partially_redeemed"].includes(gift.status)) {
    throw new Error("Gift is no longer eligible for recipient notification.");
  }
  return gift;
}

async function createOptOutUrl(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  job: RecipientJob,
): Promise<string> {
  const token = randomToken();
  const tokenHash = await sha256Hex(token);
  const issued = await service.rpc("issue_recipient_notification_optout_token", {
    p_job_id: job.id,
    p_claim_token: job.claim_token,
    p_token_hash_hex: tokenHash,
  });
  if (issued.error || issued.data?.issued !== true) {
    throw new Error("A recipient opt-out token could not be issued.");
  }

  const supabaseUrl = new URL(env("SUPABASE_URL"));
  if (supabaseUrl.protocol !== "https:" || supabaseUrl.username || supabaseUrl.password || supabaseUrl.search || supabaseUrl.hash) {
    throw new Error("The notification endpoint must use a clean HTTPS URL.");
  }
  return `${supabaseUrl.origin}/functions/v1/recipient-notification-preferences#${token}`;
}

function senderLabel(gift: GiftContext): string {
  if (gift.sender_display_mode === "anonymous") return "Someone";
  if (gift.sender_display_mode === "company") return gift.company_name?.trim() || "A company";
  return gift.sender_display_name?.trim() || "Someone";
}

function buildSms(gift: GiftContext, optOutUrl: string, publicUrl: string): string {
  const recipient = gift.recipient_name?.trim() || "there";
  const message = `Hello ${recipient}, ${senderLabel(gift)} has sent you a Rewario gift. Reference: ${gift.gift_reference}. Visit ${publicUrl} to learn more. Stop these notifications: ${optOutUrl}`;
  if (message.length > 1600) throw new Error("Rendered SMS exceeds the provider message limit.");
  return message;
}

function buildEmail(gift: GiftContext, optOutUrl: string, publicUrl: string) {
  const recipient = escapeHtml(gift.recipient_name?.trim() || "there");
  const sender = escapeHtml(senderLabel(gift));
  const reference = escapeHtml(gift.gift_reference);
  const safePublicUrl = escapeHtml(publicUrl);
  const safeOptOutUrl = escapeHtml(optOutUrl);
  return {
    subject: "A Rewario gift is waiting for you",
    html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#171114"><h2 style="color:#720D25">You have a Rewario gift</h2><p>Hello ${recipient},</p><p>${sender} has sent you a gift through Rewario.</p><p>Gift reference: <strong>${reference}</strong></p><p><a href="${safePublicUrl}">Visit Rewario</a> to learn more about receiving your gift.</p><hr><p style="font-size:12px;color:#665d60">If you do not want gift notifications through this email address, <a href="${safeOptOutUrl}">stop these notifications</a>.</p></div>`,
    text: `Hello ${gift.recipient_name?.trim() || "there"}, ${senderLabel(gift)} has sent you a Rewario gift. Reference: ${gift.gift_reference}. Visit ${publicUrl}. Stop these notifications: ${optOutUrl}`,
  };
}

function buildAdapter(route: ProviderRoute) {
  const config = route.configuration ?? {};
  if (route.provider_code === "termii") {
    if (route.secret_reference !== "TERMII_API_KEY" || route.sender_identifier !== "TERMII_SENDER_ID") {
      throw new Error("Termii route secret references do not match the approved configuration.");
    }
    const fromSecret = config.from_secret_name;
    if (fromSecret !== "TERMII_FROM") throw new Error("Termii sender configuration is invalid.");
    const baseUrl = typeof config.api_base_url === "string" ? config.api_base_url : "";
    if (baseUrl !== "https://api.ng.termii.com") {
      throw new Error("Termii API endpoint is not on the approved allow-list.");
    }
    return {
      provider: "termii" as const,
      adapter: createTermiiSmsAdapter({
        apiKey: getProviderSecret("TERMII_API_KEY"),
        senderId: getProviderSecret("TERMII_SENDER_ID"),
        from: getProviderSecret("TERMII_FROM"),
        apiBaseUrl: baseUrl,
      }),
    };
  }

  if (route.provider_code === "meta_whatsapp") {
    if (route.secret_reference !== "META_WHATSAPP_ACCESS_TOKEN" ||
        route.sender_identifier !== "META_WHATSAPP_PHONE_NUMBER_ID" ||
        config.graph_api_version_secret_name !== "META_GRAPH_API_VERSION") {
      throw new Error("Meta WhatsApp route secret references do not match the approved configuration.");
    }
    const templateName = config.approved_template_name;
    const languageCode = config.template_language_code;
    if (typeof templateName !== "string" || !/^[a-z0-9_]{2,128}$/.test(templateName) ||
        typeof languageCode !== "string" || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(languageCode) ||
        config.template_approved !== true) {
      throw new Error("An approved WhatsApp gift-notification template is not configured.");
    }
    return {
      provider: "meta_whatsapp" as const,
      templateName,
      languageCode,
      adapter: createMetaWhatsAppAdapter({
        accessToken: getProviderSecret("META_WHATSAPP_ACCESS_TOKEN"),
        phoneNumberId: getProviderSecret("META_WHATSAPP_PHONE_NUMBER_ID"),
        graphApiVersion: getProviderSecret("META_GRAPH_API_VERSION"),
      }),
    };
  }

  if (route.secret_reference !== "RESEND_API_KEY" || route.sender_identifier !== "RESEND_FROM_EMAIL") {
    throw new Error("Resend route secret references do not match the approved configuration.");
  }
  return {
    provider: "resend" as const,
    adapter: createResendEmailAdapter({
      apiKey: getProviderSecret("RESEND_API_KEY"),
      from: getProviderSecret("RESEND_FROM_EMAIL"),
    }),
  };
}

async function recordAttemptStart(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  job: RecipientJob,
  route: ProviderRoute,
): Promise<string> {
  const result = await service.from("notification_attempts").insert({
    notification_job_id: job.id,
    attempt_number: job.attempt_count,
    provider_id: route.provider_id,
    provider_config_id: route.id,
    status: "started",
    request_reference: job.idempotency_key,
    response_metadata: {},
  }).select("id").single();

  if (result.error || !result.data?.id) {
    throw new Error("Notification attempt could not be recorded.");
  }
  return result.data.id as string;
}

async function updateAttempt(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  attemptId: string,
  values: Record<string, unknown>,
): Promise<void> {
  const result = await service.from("notification_attempts")
    .update({ ...values, completed_at: new Date().toISOString() })
    .eq("id", attemptId);
  if (result.error) throw new Error("Notification attempt result could not be recorded.");
}

async function completeJob(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  job: RecipientJob,
  outcome: "accepted" | "retryable_failure" | "permanent_failure" | "unknown" | "suppressed",
  providerMessageId: string | null,
  errorCode: string | null,
): Promise<void> {
  const result = await service.rpc("complete_gift_recipient_notification_job", {
    p_job_id: job.id,
    p_claim_token: job.claim_token,
    p_outcome: outcome,
    p_provider_message_id: providerMessageId,
    p_error_code: errorCode,
  });
  if (result.error) throw new Error("Notification job completion could not be recorded.");
}

async function deliverOne(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  job: RecipientJob,
): Promise<"sent" | "retry" | "failed" | "skipped"> {
  const finalCheck = await service.rpc("validate_gift_recipient_notification_claim", {
    p_job_id: job.id,
    p_claim_token: job.claim_token,
  });
  if (finalCheck.error || finalCheck.data !== true) {
    try {
      await completeJob(service, job, "suppressed", null, "RECIPIENT_NOTIFICATION_NOT_ELIGIBLE");
    } catch {
      // A concurrent opt-out may already have cancelled and released this claim.
    }
    return "skipped";
  }

  const route = await loadPrimaryRoute(service, job.channel, job.country_code || "NG");
  const gift = await loadGift(service, job);
  const adapterConfig = buildAdapter(route);
  const publicUrl = new URL(env("REWARIO_PUBLIC_URL"));
  if (publicUrl.protocol !== "https:" || publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash) {
    throw new Error("The Rewario public URL must use a clean HTTPS URL.");
  }
  const optOutUrl = await createOptOutUrl(service, job);
  const attemptId = await recordAttemptStart(service, job, route);

  // Recheck after rendering and token issuance, immediately before the
  // provider call. This closes the avoidable window for concurrent opt-out.
  const preSendCheck = await service.rpc("validate_gift_recipient_notification_claim", {
    p_job_id: job.id,
    p_claim_token: job.claim_token,
  });
  if (preSendCheck.error) {
    await updateAttempt(service, attemptId, {
      status: "failed",
      response_metadata: { retryable: true, outcome_unknown: false },
      error_code: "PRE_SEND_VALIDATION_UNAVAILABLE",
      error_message: "Recipient eligibility could not be revalidated before provider submission.",
    });
    await completeJob(service, job, "retryable_failure", null, "PRE_SEND_VALIDATION_UNAVAILABLE");
    return "retry";
  }

  if (preSendCheck.data !== true) {
    await updateAttempt(service, attemptId, {
      status: "failed",
      response_metadata: { suppressed_before_provider_call: true, retryable: false, outcome_unknown: false },
      error_code: "RECIPIENT_OPTED_OUT",
      error_message: "Recipient consent or delivery eligibility changed before provider submission.",
    });
    try {
      await completeJob(service, job, "suppressed", null, "RECIPIENT_OPTED_OUT");
    } catch {
      // A concurrent opt-out may already have cancelled and released this claim.
    }
    return "skipped";
  }

  try {
    let providerResult: { providerMessageId: string; accepted: boolean };

    if (adapterConfig.provider === "termii" && job.channel === "sms") {
      const message = buildSms(gift, optOutUrl, publicUrl.origin);
      providerResult = await adapterConfig.adapter.send({
        to: job.recipient_contact,
        message,
      });
    } else if (adapterConfig.provider === "meta_whatsapp" && job.channel === "whatsapp") {
      providerResult = await adapterConfig.adapter.sendTemplate({
        to: job.recipient_contact,
        templateName: adapterConfig.templateName,
        languageCode: adapterConfig.languageCode,
        bodyParameters: [
          { type: "text", text: gift.recipient_name?.trim() || "there" },
          { type: "text", text: gift.gift_reference },
          { type: "text", text: optOutUrl },
        ],
      });
    } else if (adapterConfig.provider === "resend" && job.channel === "email") {
      const email = buildEmail(gift, optOutUrl, publicUrl.origin);
      providerResult = await adapterConfig.adapter.send({
        to: job.recipient_contact,
        subject: email.subject,
        html: email.html,
        text: email.text,
        idempotencyKey: job.idempotency_key,
      });
    } else {
      throw new Error("The configured primary provider does not support this channel.");
    }

    await updateAttempt(service, attemptId, {
      status: "accepted",
      provider_message_id: providerResult.providerMessageId,
      response_metadata: { accepted: providerResult.accepted === true },
      error_code: null,
      error_message: null,
    });
    await completeJob(service, job, "accepted", providerResult.providerMessageId, null);
    return "sent";
  } catch (error) {
    const providerError = error instanceof NotificationProviderError ? error : null;
    const code = providerError?.code && /^[A-Z0-9_]{1,64}$/.test(providerError.code)
      ? providerError.code
      : "NOTIFICATION_DELIVERY_FAILED";
    const outcome = providerError?.outcomeUnknown
      ? "unknown"
      : providerError?.retryable
      ? "retryable_failure"
      : "permanent_failure";

    await updateAttempt(service, attemptId, {
      status: providerError?.outcomeUnknown ? "unknown" : "failed",
      response_metadata: {
        outcome_unknown: providerError?.outcomeUnknown === true,
        retryable: providerError?.retryable === true && providerError?.outcomeUnknown !== true,
      },
      error_code: code,
      error_message: "Recipient notification provider delivery failed.",
    });
    await completeJob(service, job, outcome, null, code);
    return outcome === "retryable_failure" ? "retry" : "failed";
  }
}

function validatePublicBaseUrl(): void {
  const value = new URL(env("REWARIO_PUBLIC_URL"));
  if (value.protocol !== "https:" || value.username || value.password || value.search || value.hash) {
    throw new Error("The Rewario public URL must use a clean HTTPS URL.");
  }
}

async function handle(request: Request): Promise<Response> {
  if (request.method !== "POST") return json({ success: false }, 405);

  const expected = env("REWARIO_RECIPIENT_NOTIFICATION_WORKER_SECRET");
  const supplied = request.headers.get("x-rewario-worker-secret") ?? "";
  if (!supplied || !await constantTimeMatch(supplied, expected)) {
    return json({ success: false }, 401);
  }

  if (Deno.env.get("REWARIO_RECIPIENT_NOTIFICATION_ENABLED") !== "true") {
    return json({ success: false, code: "WORKER_DISABLED" }, 503);
  }

  validatePublicBaseUrl();
  const service = createSupabaseServiceRoleClient();
  const claimed = await service.rpc("claim_gift_recipient_notification_jobs", {
    p_limit: 5,
  });
  if (claimed.error) return json({ success: false, code: "QUEUE_CLAIM_FAILED" }, 503);

  const jobs = (claimed.data ?? []) as RecipientJob[];
  const summary = { claimed: jobs.length, sent: 0, retry: 0, failed: 0, skipped: 0 };

  for (const job of jobs) {
    try {
      const outcome = await deliverOne(service, job);
      if (outcome === "sent") summary.sent++;
      else if (outcome === "retry") summary.retry++;
      else if (outcome === "failed") summary.failed++;
      else summary.skipped++;
    } catch {
      // Never log destinations, rendered content, opt-out tokens or provider secrets.
      try {
        await completeJob(service, job, "permanent_failure", null, "WORKER_DELIVERY_ERROR");
      } catch {
        // Lease may already have been cancelled by a concurrent suppression.
      }
      summary.failed++;
    }
  }

  return json({ success: true, ...summary });
}

Deno.serve(async (request: Request): Promise<Response> => {
  try {
    return await handle(request);
  } catch {
    return json({ success: false, code: "WORKER_ERROR" }, 500);
  }
});
