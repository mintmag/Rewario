import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createTermiiSmsAdapter } from "./termii.ts";
import { NotificationProviderError } from "./types.ts";

Deno.test("Termii sends international SMS through configured HTTPS endpoint", async () => {
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};
  const adapter = createTermiiSmsAdapter({
    apiKey: "termii-test-key",
    senderId: "REWARIO",
    from: "REWARIO",
    apiBaseUrl: "https://api.ng.termii.com",
    fetchImpl: async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        message_id: "termii-message-123",
        message: "Successfully Sent",
      }), { status: 200 });
    },
  });
  const result = await adapter.send({
    to: "+2348012345678",
    message: "Your Rewario gift is ready.",
  });
  assertEquals(capturedUrl, "https://api.ng.termii.com/api/v1/connections/sms/send");
  assertEquals(capturedBody.to, "+2348012345678");
  assertEquals(capturedBody.api_key, "termii-test-key");
  assertEquals(capturedBody.message, "Your Rewario gift is ready.");
  assertEquals(result.providerMessageId, "termii-message-123");
  assert(result.accepted);
});

Deno.test("Termii rejects invalid phone destinations and oversized messages", async () => {
  const adapter = createTermiiSmsAdapter({
    apiKey: "termii-test-key",
    senderId: "REWARIO",
    from: "REWARIO",
    apiBaseUrl: "https://api.ng.termii.com",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  await assertRejects(() => adapter.send({ to: "08012345678", message: "Hello" }));
  await assertRejects(() => adapter.send({ to: "+2348012345678", message: "x".repeat(1601) }));
});

Deno.test("Termii marks transport and server failures as uncertain, not auto-retryable", async () => {
  const network = createTermiiSmsAdapter({
    apiKey: "termii-test-key",
    senderId: "REWARIO",
    from: "REWARIO",
    apiBaseUrl: "https://api.ng.termii.com",
    fetchImpl: async () => { throw new Error("socket timeout"); },
  });
  const error = await assertRejects(
    () => network.send({ to: "+2348012345678", message: "Hello" }),
    NotificationProviderError,
  );
  assertEquals(error.outcomeUnknown, true);
  assertEquals(error.retryable, false);
});
