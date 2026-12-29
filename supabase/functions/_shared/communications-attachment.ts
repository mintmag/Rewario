/** Bounded validation for inbound email authentication and quarantined attachments. */
export type EmailAuthenticationStatus = "unknown" | "authenticated" | "failed";
export function classifyEmailAuthentication(headers: unknown, senderEmail: string): EmailAuthenticationStatus {
  const source = headers && typeof headers === "object" && !Array.isArray(headers)
    ? headers as Record<string, unknown> : {};
  const key = Object.keys(source).find((name) => name.toLowerCase() === "authentication-results");
  const value = key && typeof source[key] === "string" ? (source[key] as string).slice(0, 4000) : "";
  if (!value) return "unknown";
  if (/\bdmarc=fail\b/i.test(value)) return "failed";
  if (!/\bdmarc=pass\b/i.test(value)) return "unknown";
  const from = value.match(/\bheader\.from=([a-z0-9.-]+)/i)?.[1]?.toLowerCase();
  const senderDomain = senderEmail.split("@")[1]?.toLowerCase();
  return from && senderDomain && from === senderDomain ? "authenticated" : "unknown";
}
export interface SafeAttachment {
  mimeType: "application/pdf" | "image/jpeg" | "image/png" | "text/plain";
  filename: string;
  sha256Hex: string;
  bytes: Uint8Array;
}
export function safeAttachmentFilename(value: unknown): string {
  const raw = typeof value === "string" ? value : "attachment";
  const cleaned = raw.replace(/[\\/\\\\\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").trim().slice(0, 120);
  return cleaned || "attachment";
}
export async function inspectQuarantineAttachment(
  bytes: Uint8Array,
  declaredType: string | null,
  filename: string | null,
): Promise<SafeAttachment | null> {
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) return null;
  let mimeType: SafeAttachment["mimeType"] | null = null;
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  if (starts(0x25,0x50,0x44,0x46,0x2d)) mimeType = "application/pdf";
  else if (starts(0xff,0xd8,0xff)) mimeType = "image/jpeg";
  else if (starts(0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a)) mimeType = "image/png";
  else {
    try {
      const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
      if (!text.includes("\u0000") && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) mimeType = "text/plain";
    } catch { /* binary content is not plain text */ }
  }
  if (!mimeType) return null;
  const declared = (declaredType || "").split(";")[0].trim().toLowerCase();
  if (declared && declared !== "application/octet-stream" && declared !== mimeType) return null;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha256Hex = Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2,"0")).join("");
  return {mimeType,filename:safeAttachmentFilename(filename),sha256Hex,bytes};
}
