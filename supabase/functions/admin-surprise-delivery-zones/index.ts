import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { PermissionError, hasRole } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  if (!await hasRole(user.id, "super_admin", service, { scopeType: "global", scopeId: "*" })) {
    throw new PermissionError("Only the Global Super Admin can activate or pause Surprises delivery-zone capacity.");
  }

  if (request.method === "GET") {
    const result = await service.from("surprise_delivery_zone_options")
      .select("id,zone_fee_adjustment_minor,is_available,capacity_confirmed,capacity_confirmed_at,zone:surprise_delivery_zones!inner(id,zone_code,zone_name,country_code,state_code,city_code,zone_status),option:surprise_delivery_options!inner(id,option_code,option_name,delivery_method,currency_code,option_status,minimum_delivery_days,maximum_delivery_days)")
      .order("created_at", { ascending: false }).limit(500);
    if (result.error) throw new Error("Local delivery zones could not be loaded.");
    return successResponse({ zones: result.data ?? [] }, "Local Surprises delivery zones loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const body = await parseJsonRequest(request, 8 * 1024);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("A delivery-zone update is required.");
  const value = body as Record<string, unknown>;
  const id = typeof value.zone_option_id === "string" ? value.zone_option_id.trim() : "";
  const reason = typeof value.reason === "string" ? value.reason.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ValidationError("Choose a valid local delivery-zone option.");
  if (reason.length < 5 || reason.length > 500) throw new ValidationError("Explain why the local delivery capacity is changing.");
  if (typeof value.capacity_confirmed !== "boolean" || typeof value.is_available !== "boolean") {
    throw new ValidationError("Set both operational capacity and customer availability explicitly.");
  }

  const existing = await service.from("surprise_delivery_zone_options")
    .select("id,is_available,capacity_confirmed,zone:surprise_delivery_zones!inner(id,zone_code,zone_name,country_code,state_code,city_code,zone_status),option:surprise_delivery_options!inner(option_code,option_name,option_status)")
    .eq("id", id).maybeSingle();
  if (existing.error || !existing.data) throw new ValidationError("That delivery-zone option no longer exists.");
  const relation = existing.data as any;
  const zone = Array.isArray(relation.zone) ? relation.zone[0] : relation.zone;
  const option = Array.isArray(relation.option) ? relation.option[0] : relation.option;
  if (value.capacity_confirmed === true &&
      (zone?.zone_status !== "active" || option?.option_status !== "active" || value.is_available !== true)) {
    throw new ValidationError("Capacity can only be confirmed for an active zone and active delivery option that is available to customers.");
  }

  const saved = await service.from("surprise_delivery_zone_options").update({
    is_available: value.is_available,
    capacity_confirmed: value.capacity_confirmed,
    capacity_confirmed_by: value.capacity_confirmed ? user.id : null,
    capacity_confirmed_at: value.capacity_confirmed ? new Date().toISOString() : null,
    availability_notes: reason,
    updated_at: new Date().toISOString(),
  }).eq("id", id).select("id,is_available,capacity_confirmed,capacity_confirmed_at").single();
  if (saved.error || !saved.data) throw new Error("The local delivery-zone option could not be updated.");

  const audit = await service.from("surprise_delivery_policy_audit").insert({
    country_code: String(zone.country_code),
    actor_user_id: user.id,
    action: "local_capacity_updated",
    previous_values: { is_available: relation.is_available, capacity_confirmed: relation.capacity_confirmed },
    new_values: { ...saved.data, zone_code: zone.zone_code, state_code: zone.state_code, city_code: zone.city_code, option_code: option.option_code },
    reason,
  });
  if (audit.error) throw new Error("The zone was updated but its audit entry could not be written. Contact platform operations.");
  return successResponse({ zone_option: saved.data }, "Local Surprises delivery capacity updated.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-surprise-delivery-zones", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
