import { classifyEmailAuthentication, type EmailAuthenticationStatus } from "./communications-attachment.ts";
/** Resend inbound email verification and bounded message normalisation. */
export interface NormalizedResendInboundEmail {
  channel: "email";
  providerCode: "resend";
  providerAccountId: string;
  externalContactId: string;
  contactDisplayName: string | null;
  contactEmail: string;
  providerMessageId: string;
  emailMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  threadKey: string;
  subject: string | null;
  messageText: string;
  providerTimestamp: string;
  emailAuthenticationStatus: EmailAuthenticationStatus;
  attachments: Array<{ id: string; filename: string | null; contentType: string | null; disposition: string | null; contentId: string | null; size: number | null }>;
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function clean(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;
}
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function decodeBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}
function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const result = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(result).set(bytes);
  return result;
}
export async function verifyResendWebhookSignature(
  rawBody: string,
  headers: Headers,
  secret: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const id = headers.get("svix-id")?.trim() ?? "";
  const timestamp = headers.get("svix-timestamp")?.trim() ?? "";
  const signatures = headers.get("svix-signature")?.trim() ?? "";
  if (!/^msg_[A-Za-z0-9]+$/.test(id) || !/^\d{10}$/.test(timestamp) || !secret.startsWith("whsec_")) return false;
  const timestampMs = Number(timestamp) * 1000;
  if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > 5 * 60 * 1000) return false;
  const keyBytes = decodeBase64(secret.slice(6));
  if (!keyBytes?.length) return false;
  const key = await crypto.subtle.importKey("raw", toBuffer(keyBytes), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = new TextEncoder().encode(id + "." + timestamp + "." + rawBody);
  const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, toBuffer(signed)));
  const expectedText = bytesToBase64(expected);
  for (const part of signatures.split(" ")) {
    const [version, value] = part.split(",", 2);
    if (version !== "v1" || !value) continue;
    const supplied = decodeBase64(value);
    if (supplied && constantTimeEqual(expected, supplied)) return true;
  }
  return false;
}
function emailAddress(raw: unknown): { address: string; name: string | null } | null {
  const value = clean(raw, 320);
  if (!value || /[\r\n]/.test(value)) return null;
  const match = value.match(/^(.*?)\s*<([^<>]+)>$/);
  const address = (match ? match[2] : value).trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) return null;
  const name = match ? match[1].replace(/^["']|["']$/g, "").trim().slice(0, 120) : "";
  return { address, name: name || null };
}
function headerValue(headers: unknown, name: string): string | null {
  const source = object(headers);
  const key = Object.keys(source).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key ? clean(source[key], 2000) : null;
}
function ids(value: string | null): string[] {
  if (!value) return [];
  return value.match(/<[^<>\s]{1,500}>/g)?.slice(0, 20) ?? [];
}
function htmlToText(html: string): string {
  return html
    .replace(/<\s*(script|style|noscript)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Math.min(0x10ffff, Number(n))))
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .trim();
}
export function normalizeResendInboundEmail(eventValue: unknown, receivedValue: unknown): NormalizedResendInboundEmail | null {
  const event = object(eventValue);
  if (event.type !== "email.received") return null;
  const data = object(event.data);
  const received = object(receivedValue);
  const emailId = clean(data.email_id, 100);
  const routedRecipients = Array.isArray(received.received_for) ? received.received_for : Array.isArray(data.to) ? data.to : [];
  const account = clean(routedRecipients[0], 320)?.toLowerCase() ?? null;
  const sender = emailAddress(data.from);
  if (!emailId || !account || !sender) return null;
  const text = clean(received.text, 10000);
  const html = clean(received.html, 100000);
  const body = (text ?? (html ? htmlToText(html) : "")).slice(0, 10000);
  if (!body) return null;
  const receivedHeaders = object(received.headers);
  const inReplyTo = headerValue(receivedHeaders, "in-reply-to");
  const references = ids(headerValue(receivedHeaders, "references"));
  const messageId = clean(data.message_id, 500) ?? headerValue(receivedHeaders, "message-id");
  const normalizedMessageId = messageId && /^<[^<>\s]{1,500}>$/.test(messageId) ? messageId : null;
  const threadKey = references[0] ?? ids(inReplyTo)[0] ?? normalizedMessageId ?? emailId;
  const createdAt = clean(data.created_at, 64) ?? clean(event.created_at, 64);
  const timestamp = createdAt && !Number.isNaN(Date.parse(createdAt)) ? new Date(createdAt).toISOString() : new Date().toISOString();
  const rawAttachments = Array.isArray(received.attachments) ? received.attachments.slice(0, 20) : Array.isArray(data.attachments) ? data.attachments.slice(0, 20) : [];
  const attachments = rawAttachments.map((item) => {
    const attachment = object(item);
    return {
      id: clean(attachment.id, 100) ?? "",
      filename: clean(attachment.filename, 255),
      contentType: clean(attachment.content_type, 120),
      disposition: clean(attachment.content_disposition, 40),
      contentId: clean(attachment.content_id, 255),
      size: typeof attachment.size === "number" && Number.isSafeInteger(attachment.size) && attachment.size >= 0 ? attachment.size : null,
    };
  });
  return {
    channel: "email", providerCode: "resend", providerAccountId: account,
    externalContactId: sender.address, contactDisplayName: sender.name, contactEmail: sender.address,
    providerMessageId: emailId, emailMessageId: normalizedMessageId, inReplyTo,
    references, threadKey, subject: clean(data.subject, 500), messageText: body, providerTimestamp: timestamp,
    emailAuthenticationStatus: classifyEmailAuthentication(received.authentication),
    attachments: attachments.filter((attachment) => attachment.id.length > 0),
  };
}
