import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createResendEmailAdapter } from "./resend.ts";
import { NotificationProviderError } from "./types.ts";

Deno.test("Resend sends transactional email with provider idempotency key", async () => {
  let capturedHeaders = new Headers();
  let capturedBody: Record<string, unknown> = {};
  const adapter = createResendEmailAdapter({
    apiKey: "re_test_key",
    from: "Rewario <gifts@example.com>",
    fetchImpl: async (_input, init) => {
      capturedHeaders = new Headers(init?.headers);
      capturedBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ id: "email_123" }), { status: 200 });
    },
  });
  const result = await adapter.send({
    to: "recipient@example.com",
    subject: "Your Rewario gift",
    html: "<p>Your gift is ready.</p>",
    text: "Your gift is ready.",
    idempotencyKey: "gift-credential-delivery/12345678",
  });
  assertEquals(capturedHeaders.get("Authorization"), "Bearer re_test_key");
  assertEquals(capturedHeaders.get("Idempotency-Key"), "gift-credential-delivery/12345678");
  assertEquals(capturedBody.to, ["recipient@example.com"]);
  assertEquals(result.providerMessageId, "email_123");
  assert(result.accepted);
});

Deno.test("Resend rejects malformed destination and missing idempotency key", async () => {
  const adapter = createResendEmailAdapter({
    apiKey: "re_test_key",
    from: "Rewario <gifts@example.com>",
    fetchImpl: async () => new Response(JSON.stringify({ id: "email_123" }), { status: 200 }),
  });
  await assertRejects(() => adapter.send({
    to: "not-an-email",
    subject: "Gift",
    html: "<p>Gift</p>",
    idempotencyKey: "gift-12345678",
  }));
  await assertRejects(() => adapter.send({
    to: "recipient@example.com",
    subject: "Gift",
    html: "<p>Gift</p>",
    idempotencyKey: "short",
  }));
});

Deno.test("Resend can safely retry a transport-uncertain request using the same key", async () => {
  const adapter = createResendEmailAdapter({
    apiKey: "re_test_key",
    from: "Rewario <gifts@example.com>",
    fetchImpl: async () => { throw new Error("socket timeout"); },
  });
  const error = await assertRejects(
    () => adapter.send({
      to: "recipient@example.com",
      subject: "Gift",
      html: "<p>Gift</p>",
      idempotencyKey: "gift-credential-delivery/12345678",
    }),
    NotificationProviderError,
  );
  assertEquals(error.outcomeUnknown, true);
  assertEquals(error.retryable, true);
});

Deno.test("Resend 5xx uncertainty is retryable only with the same provider idempotency key", async () => {
  const adapter = createResendEmailAdapter({
    apiKey: "re_test_key",
    from: "Rewario <gifts@example.com>",
    fetchImpl: async () => new Response(JSON.stringify({ message: "temporary provider failure" }), {
      status: 503,
    }),
  });
  const error = await assertRejects(
    () => adapter.send({
      to: "recipient@example.com",
      subject: "Gift",
      html: "<p>Gift</p>",
      idempotencyKey: "gift-credential-delivery/12345678",
    }),
    NotificationProviderError,
  );
  assertEquals(error.outcomeUnknown, true);
  assertEquals(error.retryable, true);
});
