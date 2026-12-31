/** Bounded validation for inbound email authentication and quarantined attachments. */
export type EmailAuthenticationStatus = "unknown" | "authenticated" | "failed";
export function classifyEmailAuthentication(authentication: unknown): EmailAuthenticationStatus {
  const result = authentication && typeof authentication === "object" && !Array.isArray(authentication)
    ? authentication as Record<string, unknown> : {};
  const dmarc = typeof result.dmarc === "string" ? result.dmarc.toLowerCase() : "";
  if (dmarc === "pass") return "authenticated";
  if (dmarc === "fail") return "failed";
  return "unknown";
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
  const digestInput = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(digestInput).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", digestInput);
  const sha256Hex = Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2,"0")).join("");
  return {mimeType,filename:safeAttachmentFilename(filename),sha256Hex,bytes};
}
