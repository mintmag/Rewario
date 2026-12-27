import {
  createVtpassAdapter, createVtpassRequestId, VTPASS_LIVE_BASE_URL, VTPASS_SANDBOX_BASE_URL,
} from "./vtpass.ts";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) throw new Error("Expected " + expected + ", got " + actual);
}
function response(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status, headers: { "Content-Type": "application/json" },
  });
}
const baseOptions = {
  environment: "sandbox",
  baseUrl: VTPASS_SANDBOX_BASE_URL,
  apiKey: "test-api-key",
  publicKey: "PK_test-public",
  secretKey: "SK_test-secret",
};

Deno.test("VTpass request IDs use Africa/Lagos YYYYMMDDHHmm plus unique suffix", () => {
  const id = createVtpassRequestId(new Date("2026-12-22T11:00:00.000Z"), "abc123");
  equal(id, "202612221200abc123");
  assert(/^\d{12}[A-Za-z0-9_-]+$/.test(id), "Request ID format must be valid.");
});

Deno.test("VTpass adapter accepts only matching official sandbox and live environments", () => {
  const live = createVtpassAdapter({
    ...baseOptions,
    environment: "live",
    baseUrl: "https://vtpass.com/api",
  });
  assert(live, "A configured official live endpoint should be supported.");
  let mismatchedEnvironmentRejected = false;
  try { createVtpassAdapter({ ...baseOptions, baseUrl: "https://vtpass.com/api" }); }
  catch (error) { mismatchedEnvironmentRejected = error instanceof Error && error.message.includes("does not match"); }
  assert(mismatchedEnvironmentRejected, "Sandbox mode must not use the live endpoint.");
  let untrustedHostRejected = false;
  try { createVtpassAdapter({ ...baseOptions, baseUrl: "https://attacker.example/api" }); }
  catch (error) { untrustedHostRejected = error instanceof Error && error.message.includes("does not match"); }
  assert(untrustedHostRejected, "Untrusted provider hosts must be rejected.");
});

Deno.test("VTpass airtime purchase sends documented headers and MTN payload", async () => {
  let captured: { url: string; init: RequestInit } | undefined;
  const adapter = createVtpassAdapter({
    ...baseOptions,
    fetcher: async (url, init) => {
      captured = { url: String(url), init: init ?? {} };
      return response({
        code: "000", response_description: "TRANSACTION SUCCESSFUL",
        content: { transactions: { status: "delivered", transactionId: "provider-1", product_name: "MTN Airtime" } },
      });
    },
  });
  const result = await adapter.buyAirtime({
    network: "mtn", phone: "+2348012345678", amount: 100,
    requestId: "202612221200test123",
  });
  assert(captured, "VTpass request should be captured.");
  equal(captured.url, VTPASS_SANDBOX_BASE_URL + "/pay");
  const headers = captured.init.headers as Record<string, string>;
  equal(headers["api-key"], "test-api-key");
  equal(headers["secret-key"], "SK_test-secret");
  const body = JSON.parse(String(captured.init.body));
  equal(body.serviceID, "mtn");
  equal(body.phone, "08012345678");
  equal(body.amount, 100);
  equal(result.status, "success");
  equal(result.requestId, "202612221200test123");
});

Deno.test("VTpass data purchase sends the selected variation and recipient", async () => {
  let body: Record<string, unknown> | undefined;
  const adapter = createVtpassAdapter({
    ...baseOptions,
    fetcher: async (_url, init) => {
      body = JSON.parse(String(init?.body ?? "")) as Record<string, unknown>;
      return response({ code: "000", content: { transactions: { status: "delivered" } } });
    },
  });
  const result = await adapter.buyData({
    network: "airtel", phone: "08012345678", variationCode: "airtel-1gb",
    amount: 1000, requestId: "202612221200data123",
  });
  assert(body, "VTpass data request should be captured.");
  equal(body.serviceID, "airtel-data");
  equal(body.billersCode, "08012345678");
  equal(body.variation_code, "airtel-1gb");
  equal(result.status, "success");
});

Deno.test("VTpass data catalogue uses public-key authentication", async () => {
  let captured: { url: string; init: RequestInit } | undefined;
  const adapter = createVtpassAdapter({
    ...baseOptions,
    fetcher: async (url, init) => {
      captured = { url: String(url), init: init ?? {} };
      return response({
        response_description: "000",
        content: { variations: [{ variation_code: "mtn-1gb", name: "1GB", variation_amount: "500", fixedPrice: "Yes" }] },
      });
    },
  });
  const plans = await adapter.getDataBundles("mtn");
  assert(captured, "VTpass catalogue request should be captured.");
  equal(captured.url, VTPASS_SANDBOX_BASE_URL + "/service-variations?serviceID=mtn-data");
  const headers = captured.init.headers as Record<string, string>;
  equal(headers["public-key"], "PK_test-public");
  equal(plans.length, 1);
  equal(plans[0].amountNaira, 500);
});

Deno.test("pending and unknown provider outcomes never become successful", async () => {
  const pending = createVtpassAdapter({
    ...baseOptions,
    fetcher: async () => response({ code: "001", content: { transactions: { status: "pending" } } }),
  });
  equal((await pending.buyAirtime({
    network: "glo", phone: "08012345678", amount: 100,
    requestId: "202612221200pending1",
  })).status, "pending");

  const unknown = createVtpassAdapter({
    ...baseOptions,
    fetcher: async () => response({ code: "999", response_description: "Unexpected" }),
  });
  equal((await unknown.buyAirtime({
    network: "9mobile", phone: "08012345678", amount: 100,
    requestId: "202612221200unknown1",
  })).status, "unknown");
});

Deno.test("VTpass timeout preserves request ID and marks outcome unknown", async () => {
  const adapter = createVtpassAdapter({
    ...baseOptions,
    fetcher: async () => { throw new Error("network timeout"); },
  });
  try {
    await adapter.buyAirtime({
      network: "mtn", phone: "08012345678", amount: 100,
      requestId: "202612221200timeout1",
    });
  } catch (error) {
    assert(error instanceof Error, "Expected an Error instance.");
    const details = error as Error & { code?: string; outcome?: string; requestId?: string };
    equal(details.code, "VTPASS_OUTCOME_UNKNOWN");
    equal(details.outcome, "unknown");
    equal(details.requestId, "202612221200timeout1");
    return;
  }
  throw new Error("Expected timeout to be treated as unknown.");
});

Deno.test("VTpass response code 099 is pending and 016 is a definitive failure", async () => {
  const pending = createVtpassAdapter({
    ...baseOptions,
    fetcher: async () => response({ code: "099", response_description: "TRANSACTION IS PROCESSING" }),
  });
  equal((await pending.buyAirtime({
    network: "mtn", phone: "08012345678", amount: 100,
    requestId: "202612221200code099",
  })).status, "pending");

  const failed = createVtpassAdapter({
    ...baseOptions,
    fetcher: async () => response({ code: "016", response_description: "TRANSACTION FAILED" }),
  });
  equal((await failed.buyAirtime({
    network: "mtn", phone: "08012345678", amount: 100,
    requestId: "202612221200code016",
  })).status, "failed");
});

Deno.test("VTpass requery uses the original request ID and returns current state", async () => {
  let body: Record<string, unknown> | undefined;
  const adapter = createVtpassAdapter({
    ...baseOptions,
    fetcher: async (url, init) => {
      equal(String(url), VTPASS_SANDBOX_BASE_URL + "/requery");
      body = JSON.parse(String(init?.body ?? "")) as Record<string, unknown>;
      return response({ code: "000", content: { transactions: { status: "delivered" } } });
    },
  });
  const result = await adapter.requery("202612221200requery1");
  assert(body, "VTpass requery body should be captured.");
  equal(body.request_id, "202612221200requery1");
  equal(result.status, "success");
});

Deno.test("VTpass live purchase uses the official live host when live credentials are configured", async () => {
  let capturedUrl = "";
  const adapter = createVtpassAdapter({
    environment: "live",
    apiKey: "live-api-key",
    secretKey: "SK_live-secret",
    publicKey: "PK_live-public",
    fetcher: async (url) => {
      capturedUrl = String(url);
      return response({
        code: "000", response_description: "TRANSACTION SUCCESSFUL",
        content: { transactions: { status: "delivered", transactionId: "live-provider-1" } },
      });
    },
  });
  const result = await adapter.buyAirtime({
    network: "mtn", phone: "08012345678", amount: 100,
    requestId: "202612221200live123",
  });
  equal(capturedUrl, VTPASS_LIVE_BASE_URL + "/pay");
  equal(result.status, "success");
});
