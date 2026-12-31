import { handleCorsPreflightRequest } from "./cors.ts";

Deno.test("merchant evidence and agreement upload headers pass the explicit CORS preflight allowlist", () => {
  const request = new Request("https://api.rewario.test/functions/v1/admin-merchant-agreements", {
    method: "OPTIONS",
    headers: {
      Origin: "https://rewario.test",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": [
        "authorization",
        "content-type",
        "idempotency-key",
        "x-rewario-action",
        "x-verification-case-id",
        "x-evidence-type",
        "x-file-name", "x-merchant-id", "x-agreement-id", "x-agreement-version",
        "x-template-reference", "x-agreement-expires-at", "x-signer-name",
        "x-signer-title", "x-signer-email", "x-signed-on", "x-signer-authority-confirmed",
      ].join(", "),
    },
  });
  const response = handleCorsPreflightRequest(request, {
    allowedOrigins: ["https://rewario.test"],
    allowedMethods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: [
      "authorization", "content-type", "idempotency-key",
      "x-rewario-action", "x-verification-case-id", "x-evidence-type", "x-file-name",
      "x-merchant-id", "x-agreement-id", "x-agreement-version", "x-template-reference",
      "x-agreement-expires-at", "x-signer-name", "x-signer-title", "x-signer-email",
      "x-signed-on", "x-signer-authority-confirmed",
    ],
  });
  if (!response || response.status !== 204) {
    throw new Error("Expected merchant evidence preflight to be accepted.");
  }
});

Deno.test("merchant evidence preflight rejects an unapproved request header", () => {
  const request = new Request("https://api.rewario.test/functions/v1/admin-merchant-verification-evidence", {
    method: "OPTIONS",
    headers: {
      Origin: "https://rewario.test",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, x-unapproved-header",
    },
  });
  const response = handleCorsPreflightRequest(request, {
    allowedOrigins: ["https://rewario.test"],
    allowedMethods: ["POST", "OPTIONS"],
    allowedHeaders: ["authorization"],
  });
  if (!response || response.status !== 403) {
    throw new Error("Expected an unapproved evidence request header to be denied.");
  }
});


Deno.test("Rewario production web origin is allowed when no custom origin list is configured", () => {
  const request = new Request("https://ooofhmczghtfziwefhpq.supabase.co/functions/v1/create-gift", {
    method: "OPTIONS",
    headers: {
      Origin: "https://rewario.vercel.app",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, apikey, content-type, x-client-info, idempotency-key",
    },
  });
  const response = handleCorsPreflightRequest(request);
  if (!response || response.status !== 204) {
    throw new Error("The production Rewario browser origin must pass the default CORS preflight.");
  }
});

Deno.test("Rewario CORS fallback does not allow arbitrary origins", () => {
  const request = new Request("https://ooofhmczghtfziwefhpq.supabase.co/functions/v1/create-gift", {
    method: "OPTIONS",
    headers: {
      Origin: "https://attacker.example",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, apikey, content-type",
    },
  });
  const response = handleCorsPreflightRequest(request);
  if (!response || response.status !== 403) {
    throw new Error("Unlisted browser origins must remain denied.");
  }
});
