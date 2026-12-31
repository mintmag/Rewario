import { createClient } from "npm:@supabase/supabase-js@2";
import { normalizeResendInboundEmail, verifyResendWebhookSignature } from "../_shared/resend-inbound.ts";

const MAX_WEBHOOK_BYTES = 256 * 1024;
const MAX_RECEIVED_EMAIL_BYTES = 512 * 1024;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error("Inbound email service configuration is unavailable.");
  return value;
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function supabase() {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return json(405, { success: false });
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_WEBHOOK_BYTES) return json(413, { success: false });
  const raw = await request.text();
  if (!raw || new TextEncoder().encode(raw).byteLength > MAX_WEBHOOK_BYTES) return json(413, { success: false });

  let valid = false;
  try {
    valid = await verifyResendWebhookSignature(raw, request.headers, env("RESEND_WEBHOOK_SECRET"));
  } catch {
    return json(503, { success: false, error: "Inbound email verification is not configured." });
  }
  if (!valid) return json(401, { success: false, error: "Invalid or expired provider signature." });

  let event: unknown;
  try { event = JSON.parse(raw); } catch { return json(400, { success: false, error: "Invalid provider event." }); }
  const eventRecord = object(event);
  if (eventRecord.type !== "email.received") return json(200, { success: true, ignored: true });

  const data = object(eventRecord.data);
  const emailId = typeof data.email_id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(data.email_id)
    ? data.email_id : null;
  if (!emailId) return json(400, { success: false, error: "Inbound email identifier is invalid." });

  let receivedResponse: Response;
  try {
    receivedResponse = await fetch("https://api.resend.com/emails/receiving/" + encodeURIComponent(emailId), {
      method: "GET",
      headers: { "Authorization": "Bearer " + env("RESEND_RECEIVING_API_KEY"), "Accept": "application/json" },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    return json(503, { success: false, error: "Received email content is temporarily unavailable." });
  }
  if (!receivedResponse.ok) return json(503, { success: false, error: "Received email content could not be retrieved." });
  const receivedRaw = await receivedResponse.text();
  if (new TextEncoder().encode(receivedRaw).byteLength > MAX_RECEIVED_EMAIL_BYTES) {
    return json(413, { success: false, error: "Received email exceeds the supported size." });
  }
  let received: unknown;
  try { received = JSON.parse(receivedRaw); } catch { return json(502, { success: false, error: "Received email response was invalid." }); }

  const message = normalizeResendInboundEmail(event, received);
  if (!message) return json(200, { success: true, ignored: true, reason: "unsupported_or_incomplete_email" });

  const service = supabase();
  const providerEventId = request.headers.get("svix-id")?.trim();
  if (!providerEventId) return json(401, { success: false });
  const eventInsert = await service.from("communication_provider_events").upsert({
    provider_code: "resend",
    provider_event_id: providerEventId,
    event_type: "email.received",
    processing_status: "received",
  }, { onConflict: "provider_code,provider_event_id", ignoreDuplicates: true });
  if (eventInsert.error) return json(503, { success: false, error: "Provider event could not be recorded." });

  const relatedIds = [...new Set([
    ...message.references,
    ...(message.inReplyTo?.match(/<[^<>\\s]{1,500}>/g) ?? []),
  ])].slice(-20);
  let conversationId: string | null = null;
  if (relatedIds.length) {
    const relatedMessage = await service.from("communication_messages").select("conversation_id")
      .eq("channel", "email").eq("provider_code", "resend").in("email_message_id", relatedIds).limit(1).maybeSingle();
    if (relatedMessage.error) return json(503, { success: false, error: "Email thread references could not be checked." });
    if (relatedMessage.data?.conversation_id) {
      const relatedConversation = await service.from("communication_conversations").select("id")
        .eq("id", relatedMessage.data.conversation_id).eq("channel", "email")
        .eq("provider_account_id", message.providerAccountId)
        .eq("external_contact_id", message.externalContactId).maybeSingle();
      if (relatedConversation.error) return json(503, { success: false, error: "Email thread ownership could not be checked." });
      conversationId = relatedConversation.data?.id ?? null;
    }
  }
  if (conversationId) {
    const updateConversation = await service.from("communication_conversations").update({
      last_message_at: message.providerTimestamp, updated_at: new Date().toISOString(),
    }).eq("id", conversationId);
    if (updateConversation.error) return json(503, { success: false, error: "Email conversation could not be updated." });
  } else {
    const conversation = await service.from("communication_conversations").upsert({
      channel: "email", provider_code: "resend", provider_account_id: message.providerAccountId,
      external_contact_id: message.externalContactId, contact_display_name: message.contactDisplayName,
      contact_email: message.contactEmail, email_thread_key: message.threadKey,
      last_message_at: message.providerTimestamp, updated_at: new Date().toISOString(),
    }, { onConflict: "channel,provider_account_id,external_contact_id,email_thread_key" }).select("id").single();
    if (conversation.error || !conversation.data?.id) {
      await service.from("communication_provider_events").update({ processing_status: "failed" })
        .eq("provider_code", "resend").eq("provider_event_id", providerEventId);
      return json(503, { success: false, error: "Email conversation could not be recorded." });
    }
    conversationId = conversation.data.id;
  }

  const inserted = await service.from("communication_messages").upsert({
    conversation_id: conversationId,
    channel: "email",
    provider_code: "resend",
    provider_message_id: message.providerMessageId,
    direction: "inbound",
    message_type: "text",
    subject: message.subject,
    message_text: message.messageText,
    media_metadata: { attachments: message.attachments },
    provider_timestamp: message.providerTimestamp,
    email_message_id: message.emailMessageId,
    email_in_reply_to: message.inReplyTo,
    email_references: message.references,
    email_authentication_status: message.emailAuthenticationStatus,
  }, { onConflict: "provider_code,provider_message_id", ignoreDuplicates: true });
  if (inserted.error) {
    await service.from("communication_provider_events").update({ processing_status: "failed" })
      .eq("provider_code", "resend").eq("provider_event_id", providerEventId);
    return json(503, { success: false, error: "Email message could not be recorded." });
  }
  const savedMessage = await service.from("communication_messages").select("id")
    .eq("provider_code", "resend").eq("provider_message_id", message.providerMessageId).single();
  if (savedMessage.error || !savedMessage.data?.id) {
    await service.from("communication_provider_events").update({ processing_status: "failed" })
      .eq("provider_code", "resend").eq("provider_event_id", providerEventId);
    return json(503, { success: false, error: "Email message record could not be verified." });
  }
  if (message.attachments.length) {
    const attachmentRows = message.attachments.map((attachment) => ({
      message_id: savedMessage.data.id, provider_attachment_id: attachment.id,
      filename: attachment.filename, content_type: attachment.contentType, byte_size: attachment.size,
      content_disposition: attachment.disposition, content_id: attachment.contentId,
    }));
    const savedAttachments = await service.from("communication_message_attachments").upsert(
      attachmentRows, { onConflict: "message_id,provider_attachment_id", ignoreDuplicates: true },
    );
    if (savedAttachments.error) {
      await service.from("communication_provider_events").update({ processing_status: "failed" })
        .eq("provider_code", "resend").eq("provider_event_id", providerEventId);
      return json(503, { success: false, error: "Email attachment metadata could not be recorded." });
    }
  }
  await service.from("communication_provider_events").update({
    processing_status: "processed", processed_at: new Date().toISOString(),
  }).eq("provider_code", "resend").eq("provider_event_id", providerEventId);
  return json(200, { success: true, accepted: 1 });
});
