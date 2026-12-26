/**
 * Global Super Admin control for Rewario Surprises delivery policy.
 * Country policy can remain same-state only or move to individually approved
 * inter-state routes. A route is not made orderable until capacity is confirmed.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { PermissionError, hasRole } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY_MODES = new Set(["same_state_only", "selected_inter_state_routes"]);
const STATE_CODE = /^[A-Z0-9_-]{2,12}$/;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("A delivery policy object is required.");
  }
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string, max = 500): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new ValidationError(label + " is required.");
  }
  return value.trim();
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  const isGlobalSuperAdmin = await hasRole(user.id, "super_admin", service, {
    scopeType: "global",
    scopeId: "*",
  });
  if (!isGlobalSuperAdmin) throw new PermissionError("Only the Global Super Admin can change worldwide Surprises delivery policy.");

  const url = new URL(request.url);
  const countryCode = (url.searchParams.get("country_code") || "NG").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) throw new ValidationError("A valid ISO country code is required.");

  if (request.method === "GET") {
    const [settingsResult, routesResult] = await Promise.all([
      service.from("surprise_delivery_policy_settings").select("*").eq("country_code", countryCode).maybeSingle(),
      service.from("surprise_delivery_route_rules").select("*").eq("country_code", countryCode).order("created_at", { ascending: false }).limit(200),
    ]);
    if (settingsResult.error || routesResult.error) throw new Error("Delivery policy settings could not be loaded.");
    return successResponse({
      country_code: countryCode,
      policy: settingsResult.data,
      routes: routesResult.data ?? [],
    }, "Worldwide Surprises delivery policy loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const body = record(await parseJsonRequest(request, 12 * 1024));
  const mode = requiredText(body.policy_mode, "Policy mode", 40);
  if (!POLICY_MODES.has(mode)) {
    throw new ValidationError("Choose same-state delivery or individually approved inter-state routes. Broader delivery scopes require a separate policy rollout.");
  }
  const reason = requiredText(body.reason, "A reason for this policy change", 500);
  const now = new Date().toISOString();

  let routeSnapshot: Record<string, unknown> | null = null;
  if (mode === "selected_inter_state_routes") {
    const route = record(body.route);
    const origin = requiredText(route.origin_state_code, "Origin state code", 12).toUpperCase();
    const destination = requiredText(route.destination_state_code, "Destination state code", 12).toUpperCase();
    if (!STATE_CODE.test(origin) || !STATE_CODE.test(destination) || origin === destination) {
      throw new ValidationError("An inter-state route must have two different valid state codes.");
    }
    const country = await service.from("countries").select("id").eq("iso2", countryCode).maybeSingle();
    if (country.error || !country.data?.id) throw new ValidationError("The selected country is not configured.");
    const stateRows = await service.from("states").select("code").eq("country_id", country.data.id).in("code", [origin, destination]);
    const validCodes = new Set((stateRows.data ?? []).map((row: { code: string }) => row.code));
    if (stateRows.error || !validCodes.has(origin) || !validCodes.has(destination)) {
      throw new ValidationError("Both route states must exist in the selected country's official Rewario location registry.");
    }
    const fee = route.delivery_fee_minor;
    const minDays = route.minimum_business_days;
    const maxDays = route.maximum_business_days;
    const capacityConfirmed = route.operational_capacity_confirmed === true;
    if (!Number.isSafeInteger(fee) || Number(fee) < 0 ||
        !Number.isSafeInteger(minDays) || Number(minDays) < 0 ||
        !Number.isSafeInteger(maxDays) || Number(maxDays) < Number(minDays)) {
      throw new ValidationError("Set a valid delivery charge and a complete minimum/maximum business-day estimate.");
    }
    if (typeof route.currency_code !== "string" || !/^[A-Z]{3}$/.test(route.currency_code.toUpperCase())) {
      throw new ValidationError("A valid three-letter delivery currency is required.");
    }
    const existing = await service.from("surprise_delivery_route_rules")
      .select("id,policy_snapshot").eq("country_code", countryCode)
      .eq("route_type", "inter_state").eq("origin_state_code", origin)
      .eq("destination_state_code", destination).maybeSingle();
    if (existing.error) throw new Error("The existing delivery route could not be checked.");

    const nextRoute = {
      country_code: countryCode,
      route_type: "inter_state",
      origin_state_code: origin,
      destination_state_code: destination,
      route_status: capacityConfirmed ? "active" : "draft",
      capacity_status: capacityConfirmed ? "available" : "not_configured",
      delivery_fee_minor: Number(fee),
      currency_code: route.currency_code.toUpperCase(),
      minimum_business_days: Number(minDays),
      maximum_business_days: Number(maxDays),
      requires_global_super_admin_approval: true,
      globally_approved: true,
      approved_by: user.id,
      approved_at: now,
      operational_notes: typeof route.operational_notes === "string" ? route.operational_notes.trim().slice(0, 1000) : null,
      policy_snapshot: {
        approval_reason: reason,
        operational_capacity_confirmed: capacityConfirmed,
        policy_mode: mode,
      },
      created_by: user.id,
      updated_at: now,
    };
    const routeResult = existing.data?.id
      ? await service.from("surprise_delivery_route_rules").update(nextRoute).eq("id", existing.data.id).select("*").single()
      : await service.from("surprise_delivery_route_rules").insert(nextRoute).select("*").single();
    if (routeResult.error || !routeResult.data) throw new Error("The inter-state route could not be saved.");
    routeSnapshot = routeResult.data as Record<string, unknown>;
  }

  const previous = await service.from("surprise_delivery_policy_settings")
    .select("*").eq("country_code", countryCode).maybeSingle();
  if (previous.error) throw new Error("The current delivery policy could not be checked.");

  const policy = {
    country_code: countryCode,
    policy_mode: mode,
    same_state_delivery_enabled: true,
    inter_state_delivery_enabled: mode === "selected_inter_state_routes",
    cross_border_delivery_enabled: false,
    require_global_super_admin_approval: true,
    policy_version: Number(previous.data?.policy_version ?? 0) + 1,
    changed_by: user.id,
    changed_at: now,
    change_reason: reason,
  };
  const saved = await service.from("surprise_delivery_policy_settings")
    .upsert(policy, { onConflict: "country_code" }).select("*").single();
  if (saved.error || !saved.data) throw new Error("The country delivery policy could not be saved.");

  const audit = await service.from("surprise_delivery_policy_audit").insert({
    country_code: countryCode,
    actor_user_id: user.id,
    action: "country_policy_changed",
    previous_values: previous.data ?? {},
    new_values: { policy: saved.data, route: routeSnapshot },
    reason,
  });
  if (audit.error) throw new Error("The policy was saved but its audit record could not be written. Contact platform operations before making further changes.");

  return successResponse({
    country_code: countryCode,
    policy: saved.data,
    route: routeSnapshot,
  }, "Surprises delivery policy updated by the Global Super Admin.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-surprise-delivery-policy", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
