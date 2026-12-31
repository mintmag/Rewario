/**
 * Rewario — Standard Edge Function Runtime
 *
 * Shared wrapper for Supabase Edge Function entry points.
 * It centralises preflight handling, method allow-lists, request IDs,
 * structured request logging, safe error responses and response headers.
 *
 * This wrapper does not authenticate or authorise users. Each handler must
 * perform its own verified authentication, permission and business checks.
 */

import {
  handleCorsPreflightRequest,
  REWARIO_CORS_OPTIONS,
  withCorsHeaders,
  type CorsOptions,
} from "./cors.ts";
import { handleApiError, methodNotAllowedResponse } from "./response.ts";
import { getRequestCorrelationId, logger, type RewarioLogger } from "./logger.ts";
import { createSupabaseServiceRoleClient } from "./supabase.ts";

export interface EdgeRequestContext {
  requestId: string;
  logger: RewarioLogger;
}

export type EdgeRequestHandler = (
  request: Request,
  context: EdgeRequestContext,
) => Response | Promise<Response>;

export interface EdgeHandlerOptions {
  functionName: string;
  allowedMethods?: readonly string[];
  cors?: CorsOptions;
}


type SecurityEventType =
  | "login_success"
  | "login_failure"
  | "invalid_access_token"
  | "permission_denied"
  | "privilege_escalation_attempt"
  | "unauthorised_access_attempt"
  | "rate_limit_exceeded"
  | "webhook_signature_failure"
  | "sensitive_data_access"
  | "suspicious_session"
  | "fraud_signal";

function requestSecurityContext(request: Request) {
  const headers = request.headers;
  const candidates: Array<[string, string | null]> = [
    ["cloudflare", headers.get("cf-connecting-ip")],
    ["edge-real-ip", headers.get("x-real-ip")],
    ["forwarded", headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null],
  ];
  const selected = candidates.find(([, value]) => Boolean(value?.trim()));
  const country = (headers.get("cf-ipcountry") || headers.get("x-vercel-ip-country") || "").trim().toUpperCase();
  const region = (headers.get("x-vercel-ip-country-region") || headers.get("cf-region") || "").trim().slice(0, 120);
  let city = (headers.get("x-vercel-ip-city") || headers.get("cf-ipcity") || "").trim();
  try { city = decodeURIComponent(city); } catch { /* Keep the encoded value. */ }
  return {
    ip: selected?.[1]?.slice(0, 100) ?? null,
    ipSource: selected?.[0] ?? "unavailable",
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    region: region || null,
    city: city.slice(0, 120) || null,
    userAgent: (headers.get("user-agent") || "").slice(0, 500) || null,
  };
}

async function persistSecurityEvent(
  request: Request,
  requestId: string,
  event: {
    eventType: SecurityEventType;
    severity: "info" | "low" | "medium" | "high" | "critical";
    riskScore: number;
    functionName: string;
    httpStatus: number;
    errorCode?: string | null;
    actorUserId?: string | null;
  },
): Promise<void> {
  try {
    const service = createSupabaseServiceRoleClient();
    let actorUserId = event.actorUserId ?? null;
    if (!actorUserId) {
      const token = request.headers.get("authorization")?.match(/^Bearer\\s+([^\\s]+)$/i)?.[1];
      if (token) {
        const verified = await service.auth.getUser(token);
        actorUserId = verified.error ? null : verified.data.user?.id ?? null;
      }
    }
    const source = requestSecurityContext(request);
    let eventType = event.eventType;
    let severity = event.severity;
    let riskScore = event.riskScore;
    if (eventType === "rate_limit_exceeded" && severity === "medium" && source.ip) {
      const recentLimits = await service.from("security_events")
        .select("id", { count: "exact", head: true })
        .eq("event_type", "rate_limit_exceeded")
        .eq("source_reference", source.ip)
        .gte("occurred_at", new Date(Date.now() - 10 * 60 * 1000).toISOString());
      if (!recentLimits.error && Number(recentLimits.count ?? 0) >= 4) {
        severity = "high";
        riskScore = 85;
      }
    }
    let baselineCountryChanged = false;
    let baselineIpChanged = false;
    if (event.eventType === "sensitive_data_access" && actorUserId) {
      const previousAccess = await service.from("security_events")
        .select("source_reference,country_code")
        .eq("actor_user_id", actorUserId)
        .in("event_type", ["login_success", "sensitive_data_access", "suspicious_session"])
        .order("occurred_at", { ascending: false })
        .limit(1);
      const previous = previousAccess.data?.[0];
      if (!previousAccess.error && !previous) {
        eventType = "suspicious_session";
        severity = "high";
        riskScore = 85;
      } else if (!previousAccess.error && previous) {
        const previousCountry = typeof previous.country_code === "string" ? previous.country_code.trim() : "";
        const previousIp = typeof previous.source_reference === "string" ? previous.source_reference : "";
        baselineCountryChanged = Boolean(source.country && previousCountry && source.country !== previousCountry);
        baselineIpChanged = Boolean(source.ip && previousIp && source.ip !== previousIp);
        if (baselineCountryChanged) {
          eventType = "suspicious_session";
          severity = "critical";
          riskScore = 98;
        } else if (baselineIpChanged) {
          const superAdminRole = await service.from("user_roles")
            .select("user_id")
            .eq("user_id", actorUserId)
            .eq("role_key", "super_admin")
            .eq("scope_type", "global")
            .eq("scope_id", "*")
            .maybeSingle();
          eventType = "suspicious_session";
          severity = !superAdminRole.error && superAdminRole.data ? "high" : "medium";
          riskScore = !superAdminRole.error && superAdminRole.data ? 88 : 65;
        }
      }
    }
    const regionReference = [source.city, source.region, source.country].filter(Boolean).join(", ") || null;
    const metadata = {
      function_name: event.functionName,
      request_path: new URL(request.url).pathname,
      http_method: request.method.toUpperCase(),
      http_status: event.httpStatus,
      error_code: event.errorCode ?? null,
      user_agent: source.userAgent,
      ip_source: source.ipSource,
      geo_city: source.city,
      geo_region: source.region,
      geo_country: source.country,
      location_precision: source.city || source.region ? "edge_network_estimate" : "country_or_ip_only",
      admin_network_baseline_changed: baselineCountryChanged || baselineIpChanged,
      admin_network_country_changed: baselineCountryChanged,
      admin_network_ip_changed: baselineIpChanged,
    };
    const result = await service.rpc("record_security_event", {
      p_event_type: eventType,
      p_severity: severity,
      p_actor_user_id: actorUserId,
      p_affected_user_id: null,
      p_source_type: "edge_function",
      p_source_reference: source.ip,
      p_country_code: source.country,
      p_region_reference: regionReference,
      p_risk_score: riskScore,
      p_metadata: metadata,
      p_request_id: requestId,
      p_correlation_id: requestId,
      p_occurred_at: new Date().toISOString(),
    });
    if (result.error) throw new Error("Security event persistence failed.");
  } catch {
    // Telemetry must never replace the original API response. Operational
    // monitoring should alert if the security event store is unavailable.
  }
}

function classifySecurityFailure(
  request: Request,
  functionName: string,
  status: number,
  error: unknown,
): { eventType: SecurityEventType; severity: "medium" | "high" | "critical"; riskScore: number } | null {
  const name = functionName.toLowerCase();
  const path = new URL(request.url).pathname.toLowerCase();
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  const isWebhook = name.includes("webhook") || path.includes("webhook");
  const isAdmin = name.includes("admin") || path.includes("/admin");
  if (isWebhook && status === 400) return { eventType: "fraud_signal", severity: "high", riskScore: 82 };
  if (![401, 403, 429].includes(status)) return null;
  if (isWebhook && (status === 401 || status === 403 || message.includes("signature"))) {
    return { eventType: "webhook_signature_failure", severity: "critical", riskScore: 98 };
  }
  if (status === 429 && isAdmin) return { eventType: "rate_limit_exceeded", severity: "critical", riskScore: 95 };
  if (status === 429 && (name.includes("payment") || path.includes("payment"))) return { eventType: "rate_limit_exceeded", severity: "high", riskScore: 82 };
  if (status === 429) return { eventType: "rate_limit_exceeded", severity: "medium", riskScore: 55 };
  if (status === 403 && isAdmin) {
    return { eventType: "privilege_escalation_attempt", severity: "critical", riskScore: 95 };
  }
  if (status === 403) return { eventType: "permission_denied", severity: "high", riskScore: 80 };
  const hasBearer = Boolean(request.headers.get("authorization"));
  const isPayment = name.includes("payment") || path.includes("payment");
  return {
    eventType: hasBearer ? "invalid_access_token" : "unauthorised_access_attempt",
    severity: isAdmin ? "critical" : isPayment ? "high" : "medium",
    riskScore: isAdmin ? 95 : isPayment ? 85 : 55,
  };
}

const DEFAULT_ALLOWED_METHODS = ["POST"];

function validateAllowedMethods(
  methods: readonly string[],
): string[] {
  if (
    methods.length === 0 ||
    methods.some((method) =>
      typeof method !== "string" ||
      !/^[A-Z]+$/.test(method) ||
      method === "OPTIONS"
    )
  ) {
    throw new Error("Edge Function allowed methods are invalid.");
  }

  return [...new Set(methods)];
}

function addStandardHeaders(
  response: Response,
  requestId: string,
): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Request-ID", requestId);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Wraps a business handler in the standard Rewario Edge Function runtime.
 *
 * Authentication, permission checks, rate limiting, idempotency and audit
 * recording remain explicit responsibilities of the individual handler.
 */
export function createEdgeHandler(
  handler: EdgeRequestHandler,
  options: EdgeHandlerOptions,
): (request: Request) => Promise<Response> {
  if (
    !options ||
    typeof options.functionName !== "string" ||
    options.functionName.trim().length === 0
  ) {
    throw new Error("A valid Edge Function name is required.");
  }

  const allowedMethods = validateAllowedMethods(
    options.allowedMethods ?? DEFAULT_ALLOWED_METHODS,
  );

  const corsOptions: CorsOptions = {
    ...REWARIO_CORS_OPTIONS,
    ...(options.cors ?? {}),
    allowedMethods: options.cors?.allowedMethods ??
      [...allowedMethods, "OPTIONS"],
  };

  return async (request: Request): Promise<Response> => {
    const requestId = getRequestCorrelationId(request);

    const preflight = handleCorsPreflightRequest(
      request,
      corsOptions,
    );

    if (preflight) {
      return addStandardHeaders(
        withCorsHeaders(preflight, request, corsOptions),
        requestId,
      );
    }

    if (!allowedMethods.includes(request.method.toUpperCase())) {
      const response = methodNotAllowedResponse(
        [...allowedMethods, "OPTIONS"],
        { requestId },
      );

      return withCorsHeaders(
        addStandardHeaders(response, requestId),
        request,
        corsOptions,
      );
    }

    const requestLogger = logger.child({
      requestId,
      functionName: options.functionName,
      operation: request.method.toUpperCase(),
    });

    try {
      const response = await handler(request, {
        requestId,
        logger: requestLogger,
      });

      if (!(response instanceof Response)) {
        throw new Error("Edge Function handler did not return a Response.");
      }

      const functionName = options.functionName;
      if (!response.ok) {
        const securityFailure = classifySecurityFailure(
          request,
          functionName,
          response.status,
          null,
        );
        if (securityFailure) {
          await persistSecurityEvent(request, requestId, {
            ...securityFailure,
            functionName,
            httpStatus: response.status,
          });
        }
      }
      if (response.ok && functionName.toLowerCase().includes("admin")) {
        await persistSecurityEvent(request, requestId, {
          eventType: "sensitive_data_access",
          severity: "info",
          riskScore: 10,
          functionName,
          httpStatus: response.status,
        });
      }

      return withCorsHeaders(
        addStandardHeaders(response, requestId),
        request,
        corsOptions,
      );
    } catch (error) {
      requestLogger.error("Edge Function request failed.", error);

      const response = handleApiError(error, { requestId });
      const securityFailure = classifySecurityFailure(
        request,
        options.functionName,
        response.status,
        error,
      );
      if (securityFailure) {
        await persistSecurityEvent(request, requestId, {
          ...securityFailure,
          functionName: options.functionName,
          httpStatus: response.status,
          errorCode: error && typeof error === "object" && "code" in error
            ? String((error as { code?: unknown }).code).slice(0, 100)
            : null,
        });
      }

      return withCorsHeaders(
        addStandardHeaders(response, requestId),
        request,
        corsOptions,
      );
    }
  };
}
