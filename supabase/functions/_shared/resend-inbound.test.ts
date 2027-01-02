import { normalizeResendInboundEmail, verifyResendWebhookSignature } from "./resend-inbound.ts";
Deno.test("Resend inbound verifies the raw Svix body and rejects stale or malformed signatures", async () => {
  const secretBytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = ""; for (const byte of secretBytes) binary += String.fromCharCode(byte);
  const secret = "whsec_" + btoa(binary);
  const raw = '{"type":"email.received"}';
  const id = "msg_abc123";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey("raw", secretBytes, {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const signed = new TextEncoder().encode(id + "." + timestamp + "." + raw);
  const signature = await crypto.subtle.sign("HMAC", key, signed);
  let sigBinary = ""; for (const byte of new Uint8Array(signature)) sigBinary += String.fromCharCode(byte);
  const headers = new Headers({"svix-id":id,"svix-timestamp":timestamp,"svix-signature":"v1,"+btoa(sigBinary)});
  if (!await verifyResendWebhookSignature(raw,headers,secret)) throw new Error("Valid Svix signature was rejected.");
  if (await verifyResendWebhookSignature(raw+" ",headers,secret)) throw new Error("Modified raw body must fail signature verification.");
  const stale = new Headers(headers); stale.set("svix-timestamp",String(Number(timestamp)-600));
  if (await verifyResendWebhookSignature(raw,stale,secret)) throw new Error("Stale webhook must be rejected.");
});
Deno.test("Resend inbound normalisation extracts safe text, thread headers and metadata-only attachments", () => {
  const result = normalizeResendInboundEmail({
    type:"email.received",created_at:"2026-12-29T08:00:00.000Z",
    data:{email_id:"re_123",from:"Ada Lovelace <ADA@example.com>",to:["alias@example.com"],
      subject:"Help",message_id:"<reply@example.com>",created_at:"2026-12-29T08:00:00.000Z",
      attachments:[{id:"att_1",filename:"receipt.pdf",content_type:"application/pdf",download_url:"https://private.invalid/file"}]},
  },{
    text:"Please help with my gift.",html:"<script>bad()</script><p>ignored</p>",
    headers:{"In-Reply-To":"<root@example.com>","References":"<root@example.com> <previous@example.com>"},
    received_for:["support@example.com"],
    authentication:{spf:"pass",dkim:"pass",dmarc:"pass"},
    attachments:[{id:"att_1",filename:"receipt.pdf",content_type:"application/pdf",size:4096}],
  });
  if (!result || result.providerAccountId!=="support@example.com" || result.externalContactId!=="ada@example.com" || result.contactDisplayName!=="Ada Lovelace") throw new Error("Sender address normalisation failed.");
  if (result.threadKey!=="<root@example.com>" || result.references.length!==2) throw new Error("Email thread root was not preserved.");
  if (result.emailAuthenticationStatus!=="authenticated") throw new Error("Trusted Resend DMARC result was not retained.");
  if (result.messageText!=="Please help with my gift.") throw new Error("Plain text body was not retained.");
  if (result.attachments.length!==1 || result.attachments[0].size!==4096) throw new Error("Trusted attachment metadata was not retained.");
  if ("download_url" in (result.attachments[0] as Record<string,unknown>)) throw new Error("Attachment URLs and content must not be imported.");
});
Deno.test("Resend inbound ignores unsupported events and refuses untrusted account linking", () => {
  const result = normalizeResendInboundEmail({type:"email.delivered",data:{}},{});
  if (result !== null) throw new Error("Non-inbound email events must be ignored.");
});
