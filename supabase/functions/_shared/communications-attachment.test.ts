import { classifyEmailAuthentication, inspectQuarantineAttachment, safeAttachmentFilename } from "./communications-attachment.ts";
Deno.test("Email authentication is only asserted for aligned DMARC pass", () => {
  const headers={"Authentication-Results":"mx.resend.com; spf=pass; dkim=pass; dmarc=pass header.from=example.com"};
  if(classifyEmailAuthentication(headers,"person@example.com")!=="authenticated")throw new Error("Aligned DMARC pass should be authenticated.");
  if(classifyEmailAuthentication(headers,"person@other.example")!=="unknown")throw new Error("Misaligned sender must not be marked authenticated.");
  if(classifyEmailAuthentication({"Authentication-Results":"mx.resend.com; dmarc=fail"},"person@example.com")!=="failed")throw new Error("DMARC failure should be recorded.");
  if(classifyEmailAuthentication({},"person@example.com")!=="unknown")throw new Error("Missing authentication results must remain unknown.");
});
Deno.test("Quarantine inspector accepts only supported, signature-matching file types", async () => {
  const pdf=new TextEncoder().encode("%PDF-1.7\nRewario attachment");
  const safe=await inspectQuarantineAttachment(pdf,"application/pdf","../receipt.pdf");
  if(!safe||safe.mimeType!=="application/pdf"||safe.filename.includes("/")||safe.sha256Hex.length!==64)throw new Error("Valid PDF was not safely normalised.");
  if(await inspectQuarantineAttachment(pdf,"image/png","receipt.png"))throw new Error("MIME mismatch must be rejected.");
  if(await inspectQuarantineAttachment(new Uint8Array([0,1,2,3]),"application/octet-stream","payload.bin"))throw new Error("Unknown binary content must be rejected.");
  if(await inspectQuarantineAttachment(new Uint8Array(8*1024*1024+1),"application/pdf","large.pdf"))throw new Error("Oversized attachment must be rejected.");
  if(safeAttachmentFilename("../../secret.exe")!=="_.._secret.exe")throw new Error("Path separators must be removed from filenames.");
});
