import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export interface SecuritySignalInput {
  eventType: "fraud_signal" | "webhook_signature_failure" | "unauthorised_access_attempt";
  severity: "high" | "critical";
  riskScore: number;
  provider: "paystack" | "flutterwave" | "unknown";
  reason: string;
  providerTransactionId?: string | null;
  reference?: string | null;
  actorUserId?: string | null;
  affectedUserId?: string | null;
}

async function fingerprint(value: string): Promise<string | null> {
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!secret || !value) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Persist high-risk provider/webhook signals without recording payment secrets,
 * raw provider references, card data or customer credentials.
 */
export async function recordSecuritySignal(
  service: SupabaseClient,
  request: Request,
  requestId: string,
  input: SecuritySignalInput,
): Promise<void> {
  const headers = request.headers;
  const ip = (
    headers.get("cf-connecting-ip") ||
    headers.get("x-real-ip") ||
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    ""
  ).slice(0, 100);
  const countryValue = (headers.get("cf-ipcountry") || headers.get("x-vercel-ip-country") || "").trim().toUpperCase();
  const country = /^[A-Z]{2}$/.test(countryValue) ? countryValue : null;
  const region = (headers.get("x-vercel-ip-country-region") || headers.get("cf-region") || "").trim().slice(0, 100);
  let city = (headers.get("x-vercel-ip-city") || headers.get("cf-ipcity") || "").trim();
  try { city = decodeURIComponent(city); } catch { /* Keep original. */ }
  const referenceFingerprint = input.reference ? await fingerprint(input.reference) : null;
  if (input.providerTransactionId) {
    const duplicate = await service.from("security_events")
      .select("id", { count: "exact", head: true })
      .eq("event_type", input.eventType)
      .contains("metadata", {
        provider: input.provider,
        provider_transaction_id: input.providerTransactionId,
      })
      .gte("occurred_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
    if (!duplicate.error && Number(duplicate.count ?? 0) > 0) return;
  }
  const result = await service.rpc("record_security_event", {
    p_event_type: input.eventType,
    p_severity: input.severity,
    p_actor_user_id: input.actorUserId ?? null,
    p_affected_user_id: input.affectedUserId ?? null,
    p_source_type: "payment_provider_webhook",
    p_source_reference: ip || null,
    p_country_code: country,
    p_region_reference: [city.slice(0, 100), region, country].filter(Boolean).join(", ") || null,
    p_risk_score: Math.min(100, Math.max(0, Math.trunc(input.riskScore))),
    p_metadata: {
      provider: input.provider,
      signal_reason: input.reason.slice(0, 160),
      provider_transaction_id: input.providerTransactionId?.slice(0, 120) ?? null,
      reference_fingerprint: referenceFingerprint,
      request_path: new URL(request.url).pathname,
      request_method: request.method,
      user_agent: (headers.get("user-agent") || "").slice(0, 400),
      geo_city: city.slice(0, 100) || null,
      geo_region: region || null,
      geo_country: country,
      location_precision: city || region ? "edge_network_estimate" : "country_or_ip_only",
    },
    p_request_id: requestId,
    p_correlation_id: requestId,
    p_occurred_at: new Date().toISOString(),
  });
  if (result.error) throw new Error("Payment security signal could not be persisted.");
}
