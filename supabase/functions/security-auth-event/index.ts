/**
 * Rewario authentication telemetry.
 *
 * Failed login telemetry is explicitly client-reported and is not treated as
 * proof that the supplied identifier was attacked. Successful login telemetry
 * requires a verified Supabase access token.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "security-auth-event", limit: 15, windowSeconds: 300 };

function requestLocation(request: Request) {
  const headers = request.headers;
  const country = (headers.get("cf-ipcountry") || headers.get("x-vercel-ip-country") || "").trim().toUpperCase();
  const region = (headers.get("x-vercel-ip-country-region") || headers.get("cf-region") || "").trim().slice(0, 100);
  let city = (headers.get("x-vercel-ip-city") || headers.get("cf-ipcity") || "").trim();
  try { city = decodeURIComponent(city); } catch { /* Keep original. */ }
  return {
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    region,
    city: city.slice(0, 100),
    userAgent: (headers.get("user-agent") || "").slice(0, 400),
  };
}

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 4096);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("A valid authentication event is required.");
  }
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => !["event_type", "auth_method"].includes(key))) {
    throw new ValidationError("Unsupported authentication telemetry fields.");
  }
  if (input.event_type !== "login_success" && input.event_type !== "login_failure") {
    throw new ValidationError("Unsupported authentication event.");
  }
  const authMethod = typeof input.auth_method === "string" && ["password","passkey"].includes(input.auth_method)
    ? input.auth_method
    : "unknown";

  const service = createSupabaseServiceRoleClient();
  const ip = getRequestIpIdentifier(request);
  await requireRateLimit({
    policy: POLICY,
    identifier: ip,
    store: createSupabaseRateLimitStore(service),
  });

  let actorUserId: string | null = null;
  let eventType: "login_success" | "login_failure";
  let severity: "info" | "low" | "high";
  let riskScore: number;
  let clientReported = false;

  if (input.event_type === "login_success") {
    const userClient = createSupabaseUserClient(request);
    const user = await requireAuthenticatedUser(request, userClient);
    actorUserId = user.id;
    eventType = "login_success";
    severity = "info";
    riskScore = 5;
  } else {
    eventType = "login_failure";
    clientReported = true;
    const recent = await service.from("security_events")
      .select("id", { count: "exact", head: true })
      .eq("event_type", "login_failure")
      .eq("source_reference", ip.replace(/^ip:/, ""))
      .gte("occurred_at", new Date(Date.now() - 10 * 60 * 1000).toISOString());
    const attempts = recent.error ? 0 : Number(recent.count ?? 0) + 1;
    severity = attempts >= 5 ? "high" : "low";
    riskScore = attempts >= 5 ? 85 : 25 + attempts * 5;
  }

  const location = requestLocation(request);
  const sourceIp = ip.replace(/^ip:/, "");
  const result = await service.rpc("record_security_event", {
    p_event_type: eventType,
    p_severity: severity,
    p_actor_user_id: actorUserId,
    p_affected_user_id: null,
    p_source_type: clientReported ? "client_reported_auth" : "verified_auth",
    p_source_reference: sourceIp,
    p_country_code: location.country,
    p_region_reference: [location.city, location.region, location.country].filter(Boolean).join(", ") || null,
    p_risk_score: riskScore,
    p_metadata: {
      auth_method: authMethod,
      client_reported: clientReported,
      user_agent: location.userAgent,
      geo_city: location.city || null,
      geo_region: location.region || null,
      geo_country: location.country,
      location_precision: location.city || location.region ? "edge_network_estimate" : "country_or_ip_only",
    },
    p_request_id: context.requestId,
    p_correlation_id: context.requestId,
    p_occurred_at: new Date().toISOString(),
  });
  if (result.error) throw new Error("Authentication security telemetry could not be recorded.");

  return successResponse({ recorded: true }, "Authentication event recorded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, {
  functionName: "security-auth-event",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
