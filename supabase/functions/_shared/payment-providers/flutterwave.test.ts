import { assert, assertEquals, assertFalse, assertRejects } from "jsr:@std/assert@1";
import { createFlutterwaveAdapter } from "./flutterwave.ts";

function mockFetch(payload: unknown, status = 200): typeof fetch {
  return async (_input: RequestInfo | URL, init?: RequestInit) => {
    assert(new Headers(init?.headers).get("authorization")?.startsWith("Bearer "));
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

Deno.test("Flutterwave initialization sends major-unit decimal from integer kobo", async () => {
  let requestBody: Record<string, unknown> = {};
  const fetcher: typeof fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      status: "success",
      data: { link: "https://checkout.flutterwave.com/v3/hosted/pay/session123" },
    }));
  };
  const adapter = createFlutterwaveAdapter({
    secretKey: "FLWSECK_TEST-example",
    fetcher,
  });
  const result = await adapter.initialize({
    reference: "RW12345678",
    email: "customer@example.com",
    amountMinor: 125050n,
    currency: "NGN",
    redirectUrl: "https://rewario.example/payment/callback",
    metadata: { gift_id: "gift-123" },
  });
  assertEquals(requestBody.tx_ref, "RW12345678");
  assertEquals(requestBody.amount, "1250.50");
  assertEquals(requestBody.currency, "NGN");
  assertEquals(result.reference, "RW12345678");
  assertEquals(result.checkoutUrl, "https://checkout.flutterwave.com/v3/hosted/pay/session123");
});

Deno.test("Flutterwave rejects deceptive hosted-checkout hostnames", async () => {
  const adapter = createFlutterwaveAdapter({
    secretKey: "FLWSECK_TEST-example",
    fetcher: mockFetch({
      status: "success",
      data: { link: "https://checkout.flutterwave.com.attacker.example/v3/hosted/pay/session" },
    }),
  });
  await assertRejects(() => adapter.initialize({
    reference: "RW12345678",
    email: "customer@example.com",
    amountMinor: 10000n,
    currency: "NGN",
    redirectUrl: "https://rewario.example/payment/callback",
  }));
});

Deno.test("Flutterwave rejects non-HTTPS redirect URLs before network calls", async () => {
  const adapter = createFlutterwaveAdapter({
    secretKey: "FLWSECK_TEST-example",
    fetcher: mockFetch({ status: "success", data: { link: "https://checkout.flutterwave.com/v3/hosted/pay/session" } }),
  });
  await assertRejects(() => adapter.initialize({
    reference: "RW12345678",
    email: "customer@example.com",
    amountMinor: 10000n,
    currency: "NGN",
    redirectUrl: "http://rewario.example/payment/callback",
  }));
});

Deno.test("Flutterwave verification normalizes major-unit amount to integer kobo", async () => {
  const adapter = createFlutterwaveAdapter({
    secretKey: "FLWSECK_TEST-example",
    fetcher: mockFetch({
      status: "success",
      data: {
        id: 987654,
        tx_ref: "RW12345678",
        status: "successful",
        amount: 1250.5,
        currency: "NGN",
        customer: { email: "customer@example.com" },
      },
    }),
  });
  const result = await adapter.verifyByReference("RW12345678");
  assertEquals(result.id, 987654);
  assertEquals(result.reference, "RW12345678");
  assertEquals(result.status, "successful");
  assertEquals(result.amountMinor, 125050n);
  assertEquals(result.currency, "NGN");
  assertEquals(result.customerEmail, "customer@example.com");
});

Deno.test("Flutterwave verification rejects a mismatched transaction reference", async () => {
  const adapter = createFlutterwaveAdapter({
    secretKey: "FLWSECK_TEST-example",
    fetcher: mockFetch({
      status: "success",
      data: {
        id: 987654,
        tx_ref: "RWOTHER123456",
        status: "successful",
        amount: 1250.5,
        currency: "NGN",
        customer: { email: "customer@example.com" },
      },
    }),
  });
  await assertRejects(() => adapter.verifyByReference("RW12345678"));
});

Deno.test("Flutterwave webhook HMAC-SHA256 signature verifies the exact raw body", async () => {
  const rawBody = new TextEncoder().encode('{"type":"charge.completed","id":"wbk_test"}');
  const secretHash = "a-long-random-secret-hash";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretHash),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, rawBody));
  const signature = btoa(Array.from(digest, (byte) => String.fromCharCode(byte)).join(""));
  const adapter = createFlutterwaveAdapter({
    secretKey: "FLWSECK_TEST-example",
    webhookSecretHash: secretHash,
  });
  assert(await adapter.verifyWebhookSignature(rawBody, signature));
  assertFalse(await adapter.verifyWebhookSignature(rawBody, "invalid-signature"));
  assertFalse(await adapter.verifyWebhookSignature(new TextEncoder().encode("{}"), signature));
  assertFalse(await adapter.verifyWebhookSignature(rawBody, null));
});

Deno.test("Flutterwave provider HTTP failures expose only a safe error", async () => {
  const adapter = createFlutterwaveAdapter({
    secretKey: "FLWSECK_TEST-example",
    fetcher: mockFetch({ status: "error", message: "sensitive provider diagnostics" }, 401),
  });
  await assertRejects(
    () => adapter.verifyByReference("RW12345678"),
    Error,
    "Flutterwave rejected the request.",
  );
});
