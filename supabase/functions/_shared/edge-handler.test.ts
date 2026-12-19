import { createEdgeHandler } from "./edge-handler.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const cors = {
  allowedOrigins: ["https://app.rewario.test"],
  allowedHeaders: [
    "authorization",
    "content-type",
    "x-request-id",
  ],
};

Deno.test("edge wrapper returns request ID and configured CORS headers", async () => {
  const handler = createEdgeHandler(
    (_request, context) => new Response("ok", { status: 200 }),
    {
      functionName: "test-endpoint",
      allowedMethods: ["POST"],
      cors,
    },
  );

  const response = await handler(new Request(
    "https://edge.rewario.test/test",
    {
      method: "POST",
      headers: {
        origin: "https://app.rewario.test",
        "x-request-id": "request-123456",
      },
    },
  ));

  assert(response.status === 200, "Expected successful response.");
  assert(response.headers.get("X-Request-ID") === "request-123456", "Request ID missing.");
  assert(
    response.headers.get("Access-Control-Allow-Origin") === "https://app.rewario.test",
    "Allowed origin missing.",
  );
  assert(response.headers.get("Cache-Control") === "no-store", "No-store header missing.");
  assert(response.headers.get("X-Content-Type-Options") === "nosniff", "nosniff header missing.");
});

Deno.test("edge wrapper handles valid preflight without invoking business handler", async () => {
  let invoked = false;
  const handler = createEdgeHandler(
    () => {
      invoked = true;
      return new Response("unexpected");
    },
    {
      functionName: "test-endpoint",
      allowedMethods: ["POST"],
      cors,
    },
  );

  const response = await handler(new Request(
    "https://edge.rewario.test/test",
    {
      method: "OPTIONS",
      headers: {
        origin: "https://app.rewario.test",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type",
        "x-request-id": "preflight-123",
      },
    },
  ));

  assert(response.status === 204, "Expected accepted preflight.");
  assert(!invoked, "Preflight must not invoke business handler.");
  assert(response.headers.get("X-Request-ID") === "preflight-123", "Preflight request ID missing.");
});

Deno.test("edge wrapper denies disallowed preflight origins", async () => {
  const handler = createEdgeHandler(
    () => new Response("unexpected"),
    {
      functionName: "test-endpoint",
      allowedMethods: ["POST"],
      cors,
    },
  );

  const response = await handler(new Request(
    "https://edge.rewario.test/test",
    {
      method: "OPTIONS",
      headers: {
        origin: "https://attacker.example",
        "access-control-request-method": "POST",
      },
    },
  ));

  assert(response.status === 403, "Disallowed origin must be rejected.");
});

Deno.test("edge wrapper returns 405 for methods outside the endpoint allow-list", async () => {
  let invoked = false;
  const handler = createEdgeHandler(
    () => {
      invoked = true;
      return new Response("unexpected");
    },
    {
      functionName: "test-endpoint",
      allowedMethods: ["POST"],
      cors,
    },
  );

  const response = await handler(new Request(
    "https://edge.rewario.test/test",
    { method: "GET" },
  ));

  assert(response.status === 405, "Unsupported method must return 405.");
  assert(response.headers.get("Allow") === "POST, OPTIONS", "Allow header is incorrect.");
  assert(!invoked, "Unsupported method must not invoke handler.");
});

Deno.test("edge wrapper converts unhandled errors into safe API responses", async () => {
  const handler = createEdgeHandler(
    () => {
      throw new Error("private database connection string");
    },
    {
      functionName: "test-endpoint",
      allowedMethods: ["POST"],
      cors,
    },
  );

  const response = await handler(new Request(
    "https://edge.rewario.test/test",
    {
      method: "POST",
      headers: { "x-request-id": "error-req-123" },
    },
  ));

  const body = await response.json();
  assert(response.status === 500, "Unhandled error must return 500.");
  assert(
    !JSON.stringify(body).includes("private database connection string"),
    "Internal error detail must not leak.",
  );
  assert(response.headers.get("X-Request-ID") === "error-req-123", "Error response request ID missing.");
});
