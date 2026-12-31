import { assert, assertEquals, assertFalse, assertRejects } from "jsr:@std/assert@1";
import { createFlutterwaveAdapter, isFlutterwaveCheckoutUrl } from "./flutterwave.ts";
import { parseFlutterwaveWebhookEvent, PaymentVerificationMismatchError } from "../payment-validation.ts";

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
  assert(adapter.verifyLegacyWebhookSecretHash(secretHash));
  assertFalse(adapter.verifyLegacyWebhookSecretHash("different-secret"));
  assertFalse(adapter.verifyLegacyWebhookSecretHash(null));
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

Deno.test("Flutterwave webhook parser accepts legacy v3 charge.completed payload", () => {
  const event = parseFlutterwaveWebhookEvent({
    event: "charge.completed",
    data: { id: 987654, tx_ref: "RW1234567890abcdef", status: "successful" },
  });
  assertEquals(event.event, "charge.completed");
  assertEquals(event.reference, "RW1234567890abcdef");
  assertEquals(event.providerTransactionId, "987654");
  assertEquals(event.webhookEventId, "charge.completed:RW1234567890abcdef:987654");
});

Deno.test("Flutterwave webhook parser accepts current v4 charge.completed payload", () => {
  const event = parseFlutterwaveWebhookEvent({
    id: "wbk_W5p6ktwU0jQ8RO4By860",
    type: "charge.completed",
    timestamp: 1735116884019,
    data: {
      id: "chg_Hq4oBRTJ4r",
      reference: "RW1234567890abcdef",
      status: "succeeded",
    },
  });
  assertEquals(event.event, "charge.completed");
  assertEquals(event.reference, "RW1234567890abcdef");
  assertEquals(event.providerTransactionId, "chg_Hq4oBRTJ4r");
  assertEquals(event.webhookEventId, "wbk_W5p6ktwU0jQ8RO4By860");
});

for (const [name, payload] of [
  ["missing data", { type: "charge.completed" }],
  ["missing reference", { type: "charge.completed", data: { id: "chg_123456" } }],
  ["unsafe reference", { type: "charge.completed", data: { id: "chg_123456", reference: "bad reference" } }],
  ["invalid transaction ID", { type: "charge.completed", data: { id: {}, reference: "RW1234567890abcdef" } }],
] as const) {
  Deno.test(`Flutterwave webhook parser rejects ${name}`, () => {
    try {
      parseFlutterwaveWebhookEvent(payload);
      throw new Error("Expected malformed Flutterwave webhook to be rejected.");
    } catch (error) {
      if (!(error instanceof PaymentVerificationMismatchError)) throw error;
    }
  });
}

Deno.test("Flutterwave checkout URL guard accepts only official hosted-checkout URLs", () => {
  assert(isFlutterwaveCheckoutUrl("https://checkout.flutterwave.com/v3/hosted/pay/session123"));
  for (const value of [
    "http://checkout.flutterwave.com/v3/hosted/pay/session123",
    "https://checkout.flutterwave.com.attacker.example/v3/hosted/pay/session123",
    "https://attacker.example/v3/hosted/pay/session123",
    "https://checkout.flutterwave.com/v3/hosted/pay/",
    "javascript:alert(1)",
  ]) {
    assertFalse(isFlutterwaveCheckoutUrl(value));
  }
});
