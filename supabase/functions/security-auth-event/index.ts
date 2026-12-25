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
  if (Object.keys(input).some((key) => !["event_type", "auth_method", "attempted_identifier"].includes(key))) {
    throw new ValidationError("Unsupported authentication telemetry fields.");
  }
  if (input.event_type !== "login_success" && input.event_type !== "login_failure" && input.event_type !== "password_reset_requested") {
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
  let eventType: "login_success" | "login_failure" | "suspicious_session" | "password_reset_requested";
  let severity: "info" | "low" | "medium" | "high" | "critical";
  let riskScore: number;
  let clientReported = false;
  let affectedSuperAdminId: string | null = null;
  let attemptedIdentifierFingerprint: string | null = null;

  if (input.event_type === "login_success") {
    const userClient = createSupabaseUserClient(request);
    const user = await requireAuthenticatedUser(request, userClient);
    actorUserId = user.id;
    eventType = "login_success";
    severity = "info";
    riskScore = 5;
    const privilegedRoles = await service.from("user_roles")
      .select("role_key,scope_type,scope_id")
      .eq("user_id", user.id);
    const isSuperAdmin = !privilegedRoles.error && (privilegedRoles.data ?? []).some((role) =>
      role.role_key === "super_admin" && role.scope_type === "global" && role.scope_id === "*"
    );
    const hasPrivilegedRole = !privilegedRoles.error && (privilegedRoles.data ?? []).some((role) =>
      role.role_key === "super_admin" || role.role_key.includes("admin") || role.role_key.includes("staff")
    );
    if (hasPrivilegedRole) {
      const previousLogins = await service.from("security_events")
        .select("source_reference,country_code,region_reference,metadata")
        .eq("actor_user_id", user.id)
        .in("event_type", ["login_success", "suspicious_session"])
        .order("occurred_at", { ascending: false })
        .limit(10);
      const latest = previousLogins.data?.[0];
      const currentIp = getRequestIpIdentifier(request).replace(/^ip:/, "");
      const currentCountry = requestLocation(request).country;
      if (!previousLogins.error && !latest) {
        eventType = "suspicious_session";
        severity = "high";
        riskScore = 85;
      } else if (!previousLogins.error && latest) {
        const previousCountry = typeof latest.country_code === "string" ? latest.country_code.trim() : "";
        const previousIp = typeof latest.source_reference === "string" ? latest.source_reference : "";
        if (currentCountry && previousCountry && currentCountry !== previousCountry) {
          eventType = "suspicious_session";
          severity = "critical";
          riskScore = 98;
        } else if (currentIp && previousIp && currentIp !== previousIp) {
          eventType = "suspicious_session";
          severity = isSuperAdmin ? "high" : "medium";
          riskScore = isSuperAdmin ? 88 : 65;
        }
      }
    }
  } else {
    eventType = input.event_type === "password_reset_requested" ? "password_reset_requested" : "login_failure";
    clientReported = true;
    const attemptedIdentifier = typeof input.attempted_identifier === "string"
      ? input.attempted_identifier.trim().toLowerCase().slice(0, 254)
      : "";
    const hmacSecret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (attemptedIdentifier && hmacSecret && /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(attemptedIdentifier)) {
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(hmacSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(attemptedIdentifier));
      attemptedIdentifierFingerprint = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const superAdminRole = await service.from("user_roles")
        .select("user_id").eq("role_key", "super_admin")
        .eq("scope_type", "global").eq("scope_id", "*").limit(1).maybeSingle();
      if (!superAdminRole.error && superAdminRole.data?.user_id) {
        const account = await service.auth.admin.getUserById(superAdminRole.data.user_id);
        if (!account.error && account.data.user?.email?.trim().toLowerCase() === attemptedIdentifier) {
          affectedSuperAdminId = superAdminRole.data.user_id;
        }
      }
    }
    const recent = await service.from("security_events")
      .select("id", { count: "exact", head: true })
      .eq("event_type", eventType)
      .eq("source_reference", ip.replace(/^ip:/, ""))
      .gte("occurred_at", new Date(Date.now() - 10 * 60 * 1000).toISOString());
    const attempts = recent.error ? 0 : Number(recent.count ?? 0) + 1;
    severity = affectedSuperAdminId ? "critical" : attempts >= 5 ? "high" : "low";
    riskScore = affectedSuperAdminId ? 99 : attempts >= 5 ? 85 : 25 + attempts * 5;
  }

  const location = requestLocation(request);
  const sourceIp = ip.replace(/^ip:/, "");
  const result = await service.rpc("record_security_event", {
    p_event_type: eventType,
    p_severity: severity,
    p_actor_user_id: actorUserId,
    p_affected_user_id: input.event_type !== "login_success" ? affectedSuperAdminId : null,
    p_source_type: clientReported ? "client_reported_auth" : "verified_auth",
    p_source_reference: sourceIp,
    p_country_code: location.country,
    p_region_reference: [location.city, location.region, location.country].filter(Boolean).join(", ") || null,
    p_risk_score: riskScore,
    p_metadata: {
      auth_method: authMethod,
      client_reported: clientReported,
      attempted_identifier_fingerprint: input.event_type !== "login_success" ? attemptedIdentifierFingerprint : null,
      attempted_super_admin_login: input.event_type === "login_failure" ? Boolean(affectedSuperAdminId) : false,
      attempted_super_admin_password_reset: input.event_type === "password_reset_requested" ? Boolean(affectedSuperAdminId) : false,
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
