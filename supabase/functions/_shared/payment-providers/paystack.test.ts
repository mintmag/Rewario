import { assert, assertEquals, assertFalse, assertRejects } from "jsr:@std/assert@1";
import { createPaystackAdapter } from "./paystack.ts";

function mockFetch(payload: unknown, status = 200): typeof fetch {
  return async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    assert(headers.get("authorization")?.startsWith("Bearer "));
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

Deno.test("Paystack initialization sends integer kobo and validates checkout URL", async () => {
  let body: Record<string, unknown> = {};
  const fetcher: typeof fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      status: true,
      data: {
        authorization_url: "https://checkout.paystack.com/session",
        access_code: "access",
        reference: "RW12345678",
      },
    }));
  };
  const adapter = createPaystackAdapter({ secretKey: "sk_test_secret", fetcher });
  const result = await adapter.initialize({
    reference: "RW12345678",
    email: "customer@example.com",
    amountMinor: 125050n,
    currency: "NGN",
  });
  assertEquals(body.amount, "125050");
  assertEquals(body.currency, "NGN");
  assertEquals(result.reference, "RW12345678");
});

Deno.test("Paystack rejects checkout URLs with a hostile hostname", async () => {
  const adapter = createPaystackAdapter({
    secretKey: "sk_test_secret",
    fetcher: mockFetch({
      status: true,
      data: {
        authorization_url: "https://checkout.paystack.com.attacker.example/session",
        access_code: "access",
        reference: "RW12345678",
      },
    }),
  });
  await assertRejects(() => adapter.initialize({
    reference: "RW12345678",
    email: "customer@example.com",
    amountMinor: 10000n,
    currency: "NGN",
  }));
});

Deno.test("Paystack rejects restricted keys for full transaction initialization", async () => {
  let called = false;
  const adapter = createPaystackAdapter({
    secretKey: "rk_test_restricted_key",
    fetcher: async () => {
      called = true;
      return new Response("{}");
    },
  });
  await assertRejects(() => adapter.initialize({
    reference: "RW12345678",
    email: "customer@example.com",
    amountMinor: 10000n,
    currency: "NGN",
  }));
  assertFalse(called);
});

Deno.test("Paystack rejects invalid amount and reference before network call", async () => {
  const adapter = createPaystackAdapter({
    secretKey: "sk_test_secret",
    fetcher: mockFetch({ status: true, data: {} }),
  });
  await assertRejects(() => adapter.initialize({
    reference: "bad",
    email: "customer@example.com",
    amountMinor: 100n,
    currency: "NGN",
  }));
  await assertRejects(() => adapter.initialize({
    reference: "RW12345678",
    email: "customer@example.com",
    amountMinor: 0n,
    currency: "NGN",
  }));
});

Deno.test("Paystack verification maps provider status without treating it as success", async () => {
  const adapter = createPaystackAdapter({
    secretKey: "sk_test_secret",
    fetcher: mockFetch({
      status: true,
      data: {
        id: 12345,
        reference: "RW12345678",
        status: "success",
        amount: 125050,
        currency: "NGN",
        paid_at: "2026-12-18T12:00:00.000Z",
        customer: { email: "customer@example.com" },
      },
    }),
  });
  const result = await adapter.verify("RW12345678");
  assertEquals(result.status, "success");
  assertEquals(result.amount, 125050);
  assertEquals(result.currency, "NGN");
});

Deno.test("Paystack webhook signature rejects malformed signatures", async () => {
  const adapter = createPaystackAdapter({ secretKey: "sk_test_secret" });
  assertFalse(await adapter.verifyLegacyWebhookSignature(
    new TextEncoder().encode("{}"),
    "not-a-signature",
  ));
});

Deno.test("Paystack provider HTTP errors are returned as safe failures", async () => {
  const adapter = createPaystackAdapter({
    secretKey: "sk_test_secret",
    fetcher: mockFetch({ status: false, message: "secret provider detail" }, 400),
  });
  await assertRejects(
    () => adapter.verify("RW12345678"),
    Error,
    "Payment provider rejected the request.",
  );
});

Deno.test("Paystack timestamped webhook signature validates raw body and timestamp", async () => {
  const rawBody = new TextEncoder().encode('{"event":"charge.success","data":{"amount":125050}}');
  const timestamp = 1_797_620_000;
  const signingSecret = "whsec_test_signing_secret";
  const prefix = new TextEncoder().encode(`${timestamp}.`);
  const signed = new Uint8Array(prefix.length + rawBody.length);
  signed.set(prefix);
  signed.set(rawBody, prefix.length);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingSecret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
  const hex = Array.from(digest).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const adapter = createPaystackAdapter({ webhookSigningSecret: signingSecret });
  assert(await adapter.verifyWebhookSignature(
    rawBody,
    `t=${timestamp},v1=whk_testkey:${hex}`,
    timestamp,
  ));
  assertFalse(await adapter.verifyWebhookSignature(
    rawBody,
    `t=${timestamp - 301},v1=whk_testkey:${hex}`,
    timestamp,
  ));
  assertFalse(await adapter.verifyWebhookSignature(
    new TextEncoder().encode("{}"),
    `t=${timestamp},v1=whk_testkey:${hex}`,
    timestamp,
  ));
});

Deno.test("Paystack timestamped webhook signature accepts any valid rotation signature", async () => {
  const rawBody = new TextEncoder().encode('{"event":"charge.success"}');
  const timestamp = 1_797_620_000;
  const signingSecret = "whsec_rotation_secret";
  const prefix = new TextEncoder().encode(`${timestamp}.`);
  const signed = new Uint8Array(prefix.length + rawBody.length);
  signed.set(prefix);
  signed.set(rawBody, prefix.length);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingSecret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
  const hex = Array.from(digest).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const adapter = createPaystackAdapter({ webhookSigningSecret: signingSecret });
  assert(await adapter.verifyWebhookSignature(
    rawBody,
    `t=${timestamp},v1=whk_oldkey:${"0".repeat(128)},v1=whk_newkey:${hex}`,
    timestamp,
  ));
});

Deno.test("Paystack timestamped webhook verifier rejects a non-whsec signing secret", async () => {
  const adapter = createPaystackAdapter({ webhookSigningSecret: "not-a-webhook-secret" });
  await assertRejects(() => adapter.verifyWebhookSignature(
    new TextEncoder().encode("{}"),
    `t=1797620000,v1=whk_testkey:${"0".repeat(128)}`,
    1797620000,
  ));
});
