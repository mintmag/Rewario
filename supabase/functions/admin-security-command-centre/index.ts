/**
 * Rewario Security Command Centre API.
 * Global Super Admin only. All reads/writes use a service-role client after
 * verified authentication and a live global role check.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, PermissionError } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-security-command-centre", limit: 60, windowSeconds: 300 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REVIEW_STATES = new Set(["acknowledged", "investigating", "resolved", "false_positive"]);
const SAFE_METADATA_KEYS = new Set([
  "function_name","request_path","http_method","http_status","error_code","user_agent","ip_source",
  "geo_city","geo_region","geo_country","location_precision","provider","signal_reason",
  "provider_transaction_id","reference_fingerprint","provider_config_id","previous_primary_config_id","country_id","auth_method","client_reported",
  "attempted_identifier_fingerprint","attempted_super_admin_login","attempted_super_admin_password_reset",
  "admin_network_baseline_changed","admin_network_country_changed","admin_network_ip_changed",
  "table_name","operation","role_key","permission_key","scope_type","scope_id",
  "assignment_actor_reference","actor_user_reference","provider_id","provider_code","config_id",
  "payment_method","currency_code","environment","notification_channel","is_enabled","is_active",
  "is_primary","maintenance_mode","provider_reference_configured","action_code","request_reference",
  "actor_attribution",
]);

function safeEventMetadata(value: unknown): Record<string, string | number | boolean | null> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const safe: Record<string, string | number | boolean | null> = {};
  for (const key of SAFE_METADATA_KEYS) {
    const item = source[key];
    if (typeof item === "string") safe[key] = item.slice(0, 500);
    else if (typeof item === "number" && Number.isFinite(item)) safe[key] = item;
    else if (typeof item === "boolean" || item === null) safe[key] = item;
  }
  return safe;
}


const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  if (!authorization.isSuperAdmin) {
    throw new PermissionError("The Security Command Centre is restricted to the global Super Admin.", "SUPER_ADMIN_REQUIRED");
  }

  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  if (request.method === "GET") {
    const url = new URL(request.url);
    const limitValue = Number(url.searchParams.get("limit") || "100");
    const limit = Number.isSafeInteger(limitValue) ? Math.min(200, Math.max(20, limitValue)) : 100;
    const [eventsResult, alertsResult, reviewsResult, recentCount, criticalCount] = await Promise.all([
      service.from("security_events")
        .select("id,audit_log_id,event_type,severity,status,actor_user_id,affected_user_id,source_type,source_reference,country_code,region_reference,risk_score,metadata,occurred_at")
        .order("occurred_at", { ascending: false }).limit(limit),
      service.from("security_alert_outbox")
        .select("id,security_event_id,channel,delivery_status,created_at")
        .eq("recipient_user_id", user.id).eq("channel", "in_app")
        .order("created_at", { ascending: false }).limit(200),
      service.from("security_event_reviews")
        .select("id,security_event_id,reviewer_user_id,review_status,review_note,created_at")
        .order("created_at", { ascending: false }).limit(500),
      service.from("security_events")
        .select("id", { count: "exact", head: true })
        .gte("occurred_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()),
      service.from("security_events")
        .select("id", { count: "exact", head: true })
        .in("severity", ["high", "critical"])
        .gte("occurred_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()),
    ]);
    if (eventsResult.error || alertsResult.error || reviewsResult.error || recentCount.error || criticalCount.error) {
      throw new Error("Security intelligence could not be loaded.");
    }

    const events = eventsResult.data ?? [];
    const auditIds = [...new Set(events.map((event: any) => event.audit_log_id).filter(Boolean))];
    const actorIds = [...new Set(events.flatMap((event: any) => [event.actor_user_id, event.affected_user_id]).filter(Boolean))];
    const [auditResult, profileResult] = await Promise.all([
      auditIds.length ? service.from("audit_logs")
        .select("id,actor_type,actor_reference,actor_role_snapshot,action,action_description,request_id,correlation_id")
        .in("id", auditIds) : Promise.resolve({ data: [], error: null }),
      actorIds.length ? service.from("profiles")
        .select("id,display_name,first_name,last_name")
        .in("id", actorIds) : Promise.resolve({ data: [], error: null }),
    ]);
    if (auditResult.error || profileResult.error) throw new Error("Security event identity context could not be loaded.");

    const audits = new Map((auditResult.data ?? []).map((row: any) => [row.id, row]));
    const profiles = new Map((profileResult.data ?? []).map((row: any) => [row.id, row]));
    const latestReviews = new Map<string, any>();
    for (const review of reviewsResult.data ?? []) {
      if (!latestReviews.has(review.security_event_id)) latestReviews.set(review.security_event_id, review);
    }
    const eventData = events.map((event: any) => {
      const audit = audits.get(event.audit_log_id) as any;
      const actor = event.actor_user_id ? profiles.get(event.actor_user_id) as any : null;
      const affected = event.affected_user_id ? profiles.get(event.affected_user_id) as any : null;
      return {
        ...event,
        metadata: safeEventMetadata(event.metadata),
        actor_name: actor?.display_name || [actor?.first_name, actor?.last_name].filter(Boolean).join(" ") || null,
        affected_user_name: affected?.display_name || [affected?.first_name, affected?.last_name].filter(Boolean).join(" ") || null,
        actor_type: audit?.actor_type ?? (event.actor_user_id ? "authenticated_user" : "anonymous"),
        actor_role: audit?.actor_role_snapshot ?? null,
        actor_reference: audit?.actor_reference ?? null,
        action: audit?.action ?? event.event_type,
        description: String(audit?.action_description ?? event.event_type.replaceAll("_", " ")).slice(0, 400),
        request_id: audit?.request_id ?? null,
        review: latestReviews.get(event.id) ?? null,
      };
    });
    const reviewedEventIds = new Set((reviewsResult.data ?? []).map((review: any) => review.security_event_id));
    const pendingAlertEventIds = new Set((alertsResult.data ?? [])
      .filter((alert: any) => !reviewedEventIds.has(alert.security_event_id))
      .map((alert: any) => alert.security_event_id));
    const undeliveredAlertIds = (alertsResult.data ?? [])
      .filter((alert: any) => alert.delivery_status === "pending")
      .map((alert: any) => alert.id);
    if (undeliveredAlertIds.length) {
      await service.from("security_alert_outbox")
        .update({ delivery_status: "delivered", delivered_at: new Date().toISOString() })
        .in("id", undeliveredAlertIds)
        .eq("recipient_user_id", user.id)
        .eq("channel", "in_app");
    }
    return successResponse({
      events: eventData,
      alerts: alertsResult.data ?? [],
      summary: {
        events_last_24h: recentCount.count ?? 0,
        high_critical_last_24h: criticalCount.count ?? 0,
        pending_alerts: pendingAlertEventIds.size,
      },
      location_note: "IP-based location is approximate. City and region appear only when the edge network supplies them; IP geolocation does not identify a person's exact physical location.",
    }, "Security Command Centre loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const body = await parseJsonRequest(request, 8192);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("A valid review request is required.");
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => !["security_event_id", "review_status", "review_note"].includes(key))) {
    throw new ValidationError("Unsupported security review fields.");
  }
  if (typeof input.security_event_id !== "string" || !UUID.test(input.security_event_id)) {
    throw new ValidationError("A valid security event identifier is required.");
  }
  if (typeof input.review_status !== "string" || !REVIEW_STATES.has(input.review_status)) {
    throw new ValidationError("Choose a valid investigation status.");
  }
  const note = typeof input.review_note === "string" ? input.review_note.trim() : "";
  if (note.length > 4000) throw new ValidationError("The review note is too long.");

  const event = await service.from("security_events").select("id").eq("id", input.security_event_id).maybeSingle();
  if (event.error || !event.data) throw new ValidationError("That security event could not be found.");
  const inserted = await service.from("security_event_reviews").insert({
    security_event_id: input.security_event_id,
    reviewer_user_id: user.id,
    review_status: input.review_status,
    review_note: note || null,
  }).select("id,security_event_id,review_status,review_note,created_at").single();
  if (inserted.error || !inserted.data) throw new Error("The security review could not be saved.");
  return successResponse({ review: inserted.data }, "Security investigation update recorded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, {
  functionName: "admin-security-command-centre",
  allowedMethods: ["GET", "POST"],
});

Deno.serve(handler);
