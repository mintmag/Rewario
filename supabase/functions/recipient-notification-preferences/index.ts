/**
 * Rewario — recipient notification preferences / opt-out endpoint.
 *
 * The GET response only renders a confirmation page. It never changes
 * consent. A 256-bit token is carried in the URL fragment (not sent in
 * HTTP requests or access logs) and is consumed only by an explicit POST.
 */

import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";

const MAX_BODY_BYTES = 1024;

function response(
  body: string,
  status = 200,
  contentType = "text/html; charset=utf-8",
): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store, max-age=0",
      "Pragma": "no-cache",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      "Vary": "Origin",
    },
  });
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive">
<title>Rewario notification preferences</title>
<style>
:root{color-scheme:light;font-family:Arial,sans-serif;background:#f6e8cf;color:#171114}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}
main{width:min(100%,440px);background:#fffdf8;border:1px solid #e6d7bb;border-radius:18px;padding:28px;box-shadow:0 12px 36px #17111412}
h1{font-size:24px;margin:0 0 12px;color:#720d25}p{line-height:1.55;color:#51474a}
button{width:100%;border:0;border-radius:10px;background:#720d25;color:white;font-size:16px;font-weight:700;padding:15px;cursor:pointer;margin-top:14px}
button:disabled{opacity:.55;cursor:wait}.muted{font-size:13px;color:#756b6d}
#status{margin-top:16px;min-height:24px}
</style>
</head>
<body>
<main>
<h1>Rewario notification preferences</h1>
<p id="intro">You can stop Rewario gift notifications to this contact. This will not affect the gift itself or messages sent through other channels.</p>
<button id="confirm" type="button">Stop these notifications</button>
<p id="status" role="status" aria-live="polite"></p>
<p class="muted">For your security, this link works once and expires automatically.</p>
</main>
<script>
(() => {
  const button = document.getElementById("confirm");
  const status = document.getElementById("status");
  const intro = document.getElementById("intro");
  const token = window.location.hash.slice(1);
  window.history.replaceState(null, "", window.location.pathname);
  if (!/^[a-f0-9]{64}$/.test(token)) {
    button.disabled = true;
    status.textContent = "This link is invalid, expired, or has already been used.";
    return;
  }
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = "Updating your preferences…";
    try {
      const result = await fetch(window.location.pathname, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({token})
      });
      const data = await result.json();
      if (result.ok && data.processed === true) {
        intro.textContent = "Your request has been recorded. Rewario will stop sending gift notifications to this contact through this channel.";
        status.textContent = "Notifications stopped.";
        button.hidden = true;
      } else {
        status.textContent = "This link is invalid, expired, or has already been used. No further action is needed.";
        button.disabled = true;
      }
    } catch {
      status.textContent = "We could not complete the request. Please try again shortly.";
      button.disabled = false;
    }
  });
})();
</script>
</body>
</html>`;

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(new Uint8Array(digest))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (request.method === "GET") {
    return response(PAGE);
  }

  if (request.method !== "POST") {
    return response("Method not allowed.", 405, "text/plain; charset=utf-8");
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_BODY_BYTES) {
    return response(JSON.stringify({ processed: false }), 413, "application/json; charset=utf-8");
  }

  let payload: unknown;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return response(JSON.stringify({ processed: false }), 413, "application/json; charset=utf-8");
    }
    payload = JSON.parse(raw);
  } catch {
    return response(JSON.stringify({ processed: false }), 400, "application/json; charset=utf-8");
  }

  const token = typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>).token
    : null;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
    return response(JSON.stringify({ processed: false }), 400, "application/json; charset=utf-8");
  }

  try {
    const service = createSupabaseServiceRoleClient();
    const result = await service.rpc("consume_recipient_notification_optout_token", {
      p_token_hash_hex: await hashToken(token),
    });
    if (result.error) {
      return response(JSON.stringify({ processed: false }), 503, "application/json; charset=utf-8");
    }
    return response(
      JSON.stringify({ processed: result.data?.processed === true }),
      200,
      "application/json; charset=utf-8",
    );
  } catch {
    return response(JSON.stringify({ processed: false }), 503, "application/json; charset=utf-8");
  }
});
