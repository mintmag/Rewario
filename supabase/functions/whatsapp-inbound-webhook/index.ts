import { createClient } from "npm:@supabase/supabase-js@2";
import { normalizeMetaWhatsAppInbound, classifyWhatsAppSupportPreferenceCommand } from "../_shared/communications-inbound.ts";

const MAX_BODY_BYTES = 256 * 1024;
const encoder = new TextEncoder();

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error("Webhook configuration unavailable.");
  return value;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function fromHex(value: string): Uint8Array | null {
  if (!/^(?:[a-f0-9]{2})+$/i.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

async function verifySignature(raw: Uint8Array, header: string | null): Promise<boolean> {
  if (!header?.startsWith("sha256=")) return false;
  const supplied = fromHex(header.slice(7));
  if (!supplied) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(encoder.encode(env("META_APP_SECRET"))),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, toArrayBuffer(raw)));
  return equalBytes(expected, supplied);
}

function supabase() {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

Deno.serve(async (request) => {
  if (request.method === "GET") {
    const url = new URL(request.url);
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode !== "subscribe" || !challenge || token !== env("META_WHATSAPP_VERIFY_TOKEN")) {
      return new Response("Forbidden", { status: 403 });
    }
    return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
  }

  if (request.method !== "POST") return json(405, { success: false });
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_BODY_BYTES) return json(413, { success: false });

  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength === 0 || raw.byteLength > MAX_BODY_BYTES) return json(413, { success: false });
  if (!await verifySignature(raw, request.headers.get("x-hub-signature-256"))) {
    return json(401, { success: false, error: "Invalid provider signature." });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return json(400, { success: false, error: "Invalid provider payload." });
  }
  const messages = normalizeMetaWhatsAppInbound(payload);
  if (!messages.length) return json(200, { success: true, accepted: 0 });

  const service = supabase();
  let accepted = 0;
  for (const message of messages) {
    const conversation = await service.from("communication_conversations").upsert({
      channel: message.channel,
      provider_code: message.providerCode,
      provider_account_id: message.providerAccountId,
      external_contact_id: message.externalContactId,
      contact_display_name: message.contactDisplayName,
      contact_phone: message.contactPhone,
      email_thread_key: "default",
      last_message_at: message.providerTimestamp,
      updated_at: new Date().toISOString(),
    }, {
      onConflict: "channel,provider_account_id,external_contact_id,email_thread_key",
    }).select("id").single();

    if (conversation.error || !conversation.data?.id) {
      return json(503, { success: false, error: "Conversation could not be recorded." });
    }

    const inserted = await service.from("communication_messages").upsert({
      conversation_id: conversation.data.id,
      channel: message.channel,
      provider_code: message.providerCode,
      provider_message_id: message.providerMessageId,
      direction: message.direction,
      message_type: message.messageType,
      message_text: message.messageText,
      provider_timestamp: message.providerTimestamp,
    }, {
      onConflict: "provider_code,provider_message_id",
      ignoreDuplicates: true,
    }).select("id");

    if (inserted.error) return json(503, { success: false, error: "Message could not be recorded." });
    if ((inserted.data ?? []).length > 0) accepted++;
    // Retry preference persistence even when the message row was already
    // deduplicated: a prior delivery may have stored the message but failed
    // before the preference RPC completed.
    const preference = classifyWhatsAppSupportPreferenceCommand(message.messageText);
    if (preference) {
      const recorded = await service.rpc("record_communication_channel_preference", {
        p_channel: "whatsapp", p_provider_code: "meta_whatsapp",
        p_provider_account_id: message.providerAccountId, p_external_contact_id: message.externalContactId,
        p_purpose: "support", p_event_type: preference, p_event_source: "customer_message",
        p_event_key: "meta_whatsapp:" + message.providerMessageId + ":" + preference,
        p_event_at: message.providerTimestamp, p_evidence_reference: message.providerMessageId,
        p_actor_user_id: null,
      });
      if (recorded.error) return json(503, { success: false, error: "Customer messaging preference could not be recorded." });
    }
  }

  return json(200, { success: true, accepted });
});
