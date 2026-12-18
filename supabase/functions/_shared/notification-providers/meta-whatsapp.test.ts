import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createMetaWhatsAppAdapter } from "./meta-whatsapp.ts";
import { NotificationProviderError } from "./types.ts";

Deno.test("Meta WhatsApp sends only an approved template message", async () => {
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};
  let capturedHeaders = new Headers();
  const adapter = createMetaWhatsAppAdapter({
    accessToken: "meta-test-token",
    phoneNumberId: "123456789012345",
    graphApiVersion: "v23.0",
    fetchImpl: async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = new Headers(init?.headers);
      capturedBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        messages: [{ id: "wamid.test-message-123" }],
      }), { status: 200 });
    },
  });
  const result = await adapter.sendTemplate({
    to: "+2348012345678",
    templateName: "rewario_gift_reveal",
    languageCode: "en",
    bodyParameters: [{ type: "text", text: "RW123456" }],
    idempotencyReference: "gift-credential/12345678",
  });
  assertEquals(capturedUrl, "https://graph.facebook.com/v23.0/123456789012345/messages");
  assertEquals(capturedHeaders.get("Authorization"), "Bearer meta-test-token");
  assertEquals(capturedBody.to, "2348012345678");
  assertEquals(capturedBody.type, "template");
  assertEquals((capturedBody.template as Record<string, unknown>).name, "rewario_gift_reveal");
  assertEquals(result.providerMessageId, "wamid.test-message-123");
  assert(result.accepted);
});

Deno.test("Meta WhatsApp rejects unapproved template identifiers and invalid destinations", async () => {
  const adapter = createMetaWhatsAppAdapter({
    accessToken: "meta-test-token",
    phoneNumberId: "123456789012345",
    graphApiVersion: "v23.0",
    fetchImpl: async () => new Response(JSON.stringify({
      messages: [{ id: "wamid.test-message-123" }],
    }), { status: 200 }),
  });
  await assertRejects(() => adapter.sendTemplate({
    to: "+2348012345678",
    templateName: "Free form text is not a template",
    languageCode: "en_US",
    bodyParameters: [],
    idempotencyReference: "gift-credential/12345678",
  }));
  await assertRejects(() => adapter.sendTemplate({
    to: "08012345678",
    templateName: "rewario_gift_reveal",
    languageCode: "en_US",
    bodyParameters: [],
    idempotencyReference: "gift-credential/12345678",
  }));
});

Deno.test("Meta WhatsApp marks network errors as uncertain and does not auto-retry", async () => {
  const adapter = createMetaWhatsAppAdapter({
    accessToken: "meta-test-token",
    phoneNumberId: "123456789012345",
    graphApiVersion: "v23.0",
    fetchImpl: async () => { throw new Error("socket timeout"); },
  });
  const error = await assertRejects(
    () => adapter.sendTemplate({
      to: "+2348012345678",
      templateName: "rewario_gift_reveal",
      languageCode: "en_US",
      bodyParameters: [],
      idempotencyReference: "gift-credential/12345678",
    }),
    NotificationProviderError,
  );
  assertEquals(error.outcomeUnknown, true);
  assertEquals(error.retryable, false);
});
