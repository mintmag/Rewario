import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const encoder = new TextEncoder();
const MAX_BODY_BYTES = 256 * 1024;
const MAX_CLOCK_SKEW_SECONDS = 5 * 60;

function response(status: number, body: Record<string, unknown> = { success: false }): Response {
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

function hex(bytes: Uint8Array): string {
  return Array.from(bytes).map((v) => v.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array | null {
  if (!/^(?:[a-f0-9]{2})+$/i.test(value)) return null;
  const result = new Uint8Array(value.length / 2);
  for (let i = 0; i < result.length; i++) result[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return result;
}

function fromBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

async function hmac(algorithm: "SHA-256" | "SHA-512", secret: string, data: Uint8Array): Promise<Uint8Array> {
  const keyBytes = encoder.encode(secret);
  const key = await crypto.subtle.importKey("raw", asArrayBuffer(keyBytes), { name: "HMAC", hash: algorithm }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, asArrayBuffer(data)));
}

async function verifyTermii(raw: Uint8Array, signature: string | null): Promise<boolean> {
  if (!signature) return false;
  const supplied = fromHex(signature.trim());
  if (!supplied) return false;
  return equalBytes(await hmac("SHA-512", env("TERMII_API_KEY"), raw), supplied);
}

async function verifyMeta(raw: Uint8Array, signature: string | null): Promise<boolean> {
  if (!signature?.startsWith("sha256=")) return false;
  const supplied = fromHex(signature.slice(7));
  if (!supplied) return false;
  return equalBytes(await hmac("SHA-256", env("META_APP_SECRET"), raw), supplied);
}

async function verifyResend(raw: Uint8Array, request: Request): Promise<{ valid: boolean; eventId: string | null }> {
  const id = request.headers.get("svix-id");
  const timestamp = request.headers.get("svix-timestamp");
  const signatures = request.headers.get("svix-signature");
  if (!id || !timestamp || !signatures || !/^msg_[A-Za-z0-9_-]{8,128}$/.test(id)) return { valid: false, eventId: null };
  const seconds = Number(timestamp);
  if (!Number.isInteger(seconds) || Math.abs(Date.now() / 1000 - seconds) > MAX_CLOCK_SKEW_SECONDS) return { valid: false, eventId: null };

  const secret = env("RESEND_WEBHOOK_SECRET");
  if (!secret.startsWith("whsec_")) return { valid: false, eventId: null };
  const key = fromBase64(secret.slice(6));
  if (!key) return { valid: false, eventId: null };
  const signingKey = await crypto.subtle.importKey("raw", asArrayBuffer(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = encoder.encode(`${id}.${timestamp}.`);
  const payload = new Uint8Array(signed.length + raw.length);
  payload.set(signed);
  payload.set(raw, signed.length);
  const expected = new Uint8Array(await crypto.subtle.sign("HMAC", signingKey, asArrayBuffer(payload)));

  const candidates = signatures.split(" ").map((item) => item.trim()).filter((item) => item.startsWith("v1,")).map((item) => fromBase64(item.slice(3))).filter((item): item is Uint8Array => item !== null);
  return { valid: candidates.some((candidate) => equalBytes(expected, candidate)), eventId: id };
}

type NormalizedEvent = {
  messageId: string;
  eventId: string;
  eventType: "sent" | "delivered" | "read" | "failed" | "undelivered" | "expired";
  timestamp: string;
  metadata: Record<string, unknown>;
};

function isoTimestamp(value: unknown, fallback: string): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const millis = value < 10_000_000_000 ? value * 1000 : value;
    const date = new Date(millis);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof value === "string" && value.length <= 64) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return fallback;
}

function normalizeTermii(body: Record<string, unknown>): NormalizedEvent | null {
  const messageId = typeof body.message_id === "string" ? body.message_id : "";
  const rawStatus = typeof body.status === "string" ? body.status.toLowerCase() : "";
  const map: Record<string, NormalizedEvent["eventType"]> = {
    "message sent": "sent",
    sent: "sent",
    delivered: "delivered",
    "message failed": "failed",
    rejected: "failed",
    expired: "expired",
    "dnd active on phone number": "undelivered",
  };
  const eventType = map[rawStatus];
  // A message can generate several status callbacks. Include status and
  // provider event time so a shared message/event identifier cannot collapse
  // a later delivery confirmation into an earlier "sent" event.
  const providerEventId = typeof body.id === "string" ? body.id : "";
  const eventId = messageId
    ? `${providerEventId || messageId}:${rawStatus}:${String(body.sent_at ?? "")}`.slice(0, 255)
    : "";
  if (!messageId || !eventId || !eventType) return null;
  return {
    messageId, eventId, eventType,
    timestamp: isoTimestamp(body.sent_at, new Date().toISOString()),
    metadata: { provider: "termii", provider_status: rawStatus },
  };
}

function normalizeMeta(body: Record<string, unknown>): NormalizedEvent[] {
  const entry = Array.isArray(body.entry) ? body.entry : [];
  const events: NormalizedEvent[] = [];
  for (const item of entry) {
    if (!item || typeof item !== "object") continue;
    const changes = Array.isArray((item as Record<string, unknown>).changes) ? (item as Record<string, unknown>).changes as unknown[] : [];
    for (const change of changes) {
      if (!change || typeof change !== "object") continue;
      const value = (change as Record<string, unknown>).value;
      if (!value || typeof value !== "object") continue;
      const statuses = Array.isArray((value as Record<string, unknown>).statuses) ? (value as Record<string, unknown>).statuses as unknown[] : [];
      for (const statusItem of statuses) {
        if (!statusItem || typeof statusItem !== "object") continue;
        const status = statusItem as Record<string, unknown>;
        const messageId = typeof status.id === "string" ? status.id : "";
        const state = typeof status.status === "string" ? status.status.toLowerCase() : "";
        if (!messageId || !["sent", "delivered", "read", "failed"].includes(state)) continue;
        const timestamp = isoTimestamp(status.timestamp, new Date().toISOString());
        events.push({
          messageId,
          eventId: `${messageId}:${state}:${timestamp}`,
          eventType: state as NormalizedEvent["eventType"],
          timestamp,
          metadata: { provider: "meta_whatsapp", provider_status: state },
        });
      }
    }
  }
  return events;
}

function normalizeResend(body: Record<string, unknown>, eventId: string): NormalizedEvent | null {
  const type = typeof body.type === "string" ? body.type : "";
  const data = body.data && typeof body.data === "object" ? body.data as Record<string, unknown> : {};
  const messageId = typeof data.email_id === "string" ? data.email_id : "";
  const map: Record<string, NormalizedEvent["eventType"]> = {
    "email.sent": "sent",
    "email.delivered": "delivered",
    "email.bounced": "undelivered",
    "email.failed": "failed",
    "email.delivery_delayed": "sent",
  };
  const eventType = map[type];
  if (!messageId || !eventType || !eventId) return null;
  return {
    messageId, eventId, eventType,
    timestamp: isoTimestamp(body.created_at, new Date().toISOString()),
    metadata: { provider: "resend", provider_event_type: type },
  };
}

async function recordEvents(providerCode: string, events: NormalizedEvent[]): Promise<boolean> {
  if (events.length === 0 || events.length > 100) return false;
  const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  for (const event of events) {
    let communicationsReplyHandled = false;
    if (providerCode === "meta_whatsapp") {
      const outbound = await service.from("communication_outbound_whatsapp_replies")
        .select("id,conversation_id,reply_status")
        .eq("provider_message_id", event.messageId).maybeSingle();
      if (outbound.error) return false;
      if (outbound.data) {
        communicationsReplyHandled = true;
        const eventInsert = await service.from("communication_outbound_whatsapp_events").insert({
          reply_id: outbound.data.id,
          conversation_id: outbound.data.conversation_id,
          provider_event_id: event.eventId,
          event_type: event.eventType,
          actor_user_id: null,
          event_metadata: event.metadata,
        });
        if (eventInsert.error && !String(eventInsert.error.message || "").toLowerCase().includes("duplicate")) return false;
        const nextStatus = event.eventType;
        const rank: Record<string, number> = { sending: 0, accepted: 1, sent: 2, delivered: 3, read: 4 };
        const currentStatus = String(outbound.data.reply_status || "sending");
        const canAdvance = currentStatus !== "failed" && (nextStatus === "failed" ||
          (rank[nextStatus] !== undefined && rank[nextStatus] >= (rank[currentStatus] ?? 0)));
        if (["sent", "delivered", "read", "failed"].includes(nextStatus) && canAdvance) {
          const updated = await service.from("communication_outbound_whatsapp_replies")
            .update({ reply_status: nextStatus, last_status_at: event.timestamp, updated_at: new Date().toISOString() })
            .eq("id", outbound.data.id).eq("reply_status", currentStatus);
          if (updated.error) return false;
        }
      }
    }
    if (communicationsReplyHandled) continue;
    const { data, error } = await service.rpc("record_recipient_notification_delivery_event", {
      p_provider_code: providerCode,
      p_provider_message_id: event.messageId,
      p_provider_event_id: event.eventId,
      p_event_type: event.eventType,
      p_event_timestamp: event.timestamp,
      p_sanitized_metadata: event.metadata,
    });
    if (error || data?.processed !== true) return false;
  }
  return true;
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const provider = url.pathname.split("/").filter(Boolean).at(-1);

  if (provider === "meta" && request.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode !== "subscribe" || !challenge || challenge.length > 512) return new Response("Forbidden", { status: 403 });
    const expected = env("META_WEBHOOK_VERIFY_TOKEN");
    if (!token || token !== expected) return new Response("Forbidden", { status: 403 });
    return new Response(challenge, { status: 200, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
  }

  if (!["termii", "meta", "resend"].includes(provider ?? "")) return response(404);
  if (request.method !== "POST") return response(405);
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length === 0 || raw.length > MAX_BODY_BYTES) return response(413);

  // Authenticate the exact raw bytes before parsing or interpreting payload data.
  let resendEventId: string | null = null;
  if (provider === "termii" && !await verifyTermii(raw, request.headers.get("x-termii-signature"))) {
    return response(401);
  }
  if (provider === "meta" && !await verifyMeta(raw, request.headers.get("x-hub-signature-256"))) {
    return response(401);
  }
  if (provider === "resend") {
    const verification = await verifyResend(raw, request);
    if (!verification.valid || !verification.eventId) return response(401);
    resendEventId = verification.eventId;
  }

  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { return response(400); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return response(400);
  const body = parsed as Record<string, unknown>;

  if (provider === "termii") {
    const event = normalizeTermii(body);
    if (!event) return response(200, { success: true, ignored: true });
    return await recordEvents("termii", [event]) ? response(200, { success: true }) : response(503);
  }

  if (provider === "meta") {
    const events = normalizeMeta(body);
    if (events.length === 0) return response(200, { success: true, ignored: true });
    return await recordEvents("meta_whatsapp", events) ? response(200, { success: true }) : response(503);
  }

  const event = normalizeResend(body, resendEventId ?? "");
  if (!event) return response(200, { success: true, ignored: true });
  return await recordEvents("resend", [event]) ? response(200, { success: true }) : response(503);
}

Deno.serve(async (request: Request) => {
  try {
    return await handle(request);
  } catch {
    // Provider payloads, destination details and signature material are never logged.
    return response(500);
  }
});
