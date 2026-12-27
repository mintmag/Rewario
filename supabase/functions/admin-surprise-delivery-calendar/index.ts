import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { PermissionError, hasPermission, hasRole } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ValidationError("A delivery calendar configuration is required.");
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, max = 100): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new ValidationError(label + " is required.");
  return value.trim();
}

async function hasExactCityAssignment(service: any, userId: string, countryCode: string, stateCode: string, cityCode: string): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await service.from("regional_admin_assignments").select("id")
    .eq("user_id", userId).eq("administrative_scope", "city")
    .eq("country_code", countryCode).eq("state_code", stateCode)
    .eq("city_code", cityCode).eq("assignment_status", "active")
    .lte("starts_at", now).or("expires_at.is.null,expires_at.gt." + now).limit(1);
  if (result.error) throw new Error("Regional administrator scope could not be verified.");
  return Array.isArray(result.data) && result.data.length > 0;
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  const isGlobalSuperAdmin = await hasRole(user.id, "super_admin", service, { scopeType: "global", scopeId: "*" });
  const url = new URL(request.url);
  const countryCode = (url.searchParams.get("country_code") || "NG").trim().toUpperCase();
  const stateCode = (url.searchParams.get("state_code") || "").trim().toUpperCase();
  const cityCode = (url.searchParams.get("city_code") || "*").trim().toLowerCase();
  if (!/^[A-Z]{2}$/.test(countryCode) || !/^[A-Z0-9_-]{2,12}$/.test(stateCode) ||
      (cityCode !== "*" && !/^[a-z0-9][a-z0-9_-]{1,63}$/.test(cityCode))) {
    throw new ValidationError("Choose a valid country, state and city code.");
  }
  const hasStateDeliveryAccess = await hasPermission(user.id, "manage_delivery", service, { scopeType: "state", scopeId: stateCode });
  const hasCityDeliveryAccess = cityCode !== "*" &&
    await hasPermission(user.id, "manage_delivery", service, { scopeType: "city", scopeId: cityCode }) &&
    await hasExactCityAssignment(service, user.id, countryCode, stateCode, cityCode);
  const hasCountryDeliveryAccess = await hasPermission(user.id, "manage_delivery", service, { scopeType: "country", scopeId: countryCode });
  if (!isGlobalSuperAdmin && !hasStateDeliveryAccess && !hasCityDeliveryAccess && !hasCountryDeliveryAccess) {
    throw new PermissionError("You can only manage delivery calendars within your assigned country, state or city.");
  }

  if (request.method === "GET") {
    const [schedule, exceptions] = await Promise.all([
      service.from("surprise_delivery_state_schedules").select("*").eq("country_code", countryCode).eq("state_code", stateCode).eq("city_code", cityCode).maybeSingle(),
      service.from("surprise_delivery_calendar_exceptions").select("*").eq("country_code", countryCode).eq("state_code", stateCode).eq("city_code", cityCode).gte("exception_date", new Date().toISOString().slice(0,10)).order("exception_date").limit(100),
    ]);
    if (schedule.error || exceptions.error) throw new Error("The delivery calendar could not be loaded.");
    return successResponse({ country_code: countryCode, state_code: stateCode, city_code: cityCode, schedule: schedule.data, exceptions: exceptions.data ?? [] }, "Surprises delivery calendar loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const body = object(await parseJsonRequest(request, 16 * 1024));
  const reason = text(body.reason, "A reason for changing the delivery calendar", 500);
  const timezone = text(body.timezone_name, "A valid IANA time zone", 100);
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }).format(new Date()); }
  catch { throw new ValidationError("Enter a valid IANA time zone."); }
  const workingDays = body.working_days;
  if (!Array.isArray(workingDays) || !workingDays.length || workingDays.length > 7 ||
      workingDays.some((day) => !Number.isInteger(day) || Number(day) < 1 || Number(day) > 7) ||
      new Set(workingDays).size !== workingDays.length) {
    throw new ValidationError("Choose one or more unique working weekdays (1=Monday through 7=Sunday).");
  }
  const cutoff = text(body.order_cutoff_local, "A local order cut-off time", 5);
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cutoff)) throw new ValidationError("Enter the cut-off in 24-hour HH:MM format.");
  const prepMin = body.preparation_minimum_business_days;
  const prepMax = body.preparation_maximum_business_days;
  if (!Number.isSafeInteger(prepMin) || !Number.isSafeInteger(prepMax) || Number(prepMin) < 0 || Number(prepMax) < Number(prepMin) || Number(prepMax) > 60) {
    throw new ValidationError("Enter valid minimum and maximum preparation business days.");
  }
  const country = await service.from("countries").select("id").eq("iso2", countryCode).eq("is_active", true).maybeSingle();
  if (country.error || !country.data) throw new ValidationError("The country is not active in Rewario.");
  const state = await service.from("states").select("id,code").eq("country_id", country.data.id).eq("code", stateCode).eq("is_active", true).maybeSingle();
  if (state.error || !state.data) throw new ValidationError("The state is not active in the Rewario location directory.");
  if (cityCode !== "*") {
    const city = await service.from("cities").select("id").eq("state_id", state.data.id)
      .eq("slug", cityCode).eq("is_active", true).maybeSingle();
    if (city.error || !city.data) throw new ValidationError("Choose an active city within the selected state.");
  }

  const previous = await service.from("surprise_delivery_state_schedules").select("*").eq("country_code", countryCode).eq("state_code", stateCode).eq("city_code", cityCode).maybeSingle();
  if (previous.error) throw new Error("The existing delivery calendar could not be read.");
  const saved = await service.from("surprise_delivery_state_schedules").upsert({
    country_code: countryCode, state_code: stateCode, city_code: cityCode, timezone_name: timezone,
    working_days: workingDays, order_cutoff_local: cutoff,
    preparation_minimum_business_days: Number(prepMin), preparation_maximum_business_days: Number(prepMax),
    schedule_status: "active", updated_by: user.id, change_reason: reason, updated_at: new Date().toISOString(),
  }, { onConflict: "country_code,state_code,city_code" }).select("*").single();
  if (saved.error || !saved.data) throw new Error("The delivery calendar could not be saved.");

  const rawExceptions = body.exceptions;
  if (rawExceptions !== undefined) {
    if (!Array.isArray(rawExceptions) || rawExceptions.length > 100) throw new ValidationError("Provide no more than 100 calendar exceptions at a time.");
    const rows = rawExceptions.map((item) => {
      const entry = object(item);
      const date = text(entry.exception_date, "An exception date", 10);
      const name = text(entry.exception_name, "A holiday or closure name", 120);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + "T00:00:00Z")) ||
          new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) throw new ValidationError("Calendar exception dates must use YYYY-MM-DD.");
      if (entry.is_working_day !== undefined && typeof entry.is_working_day !== "boolean") throw new ValidationError("Calendar exception working-day override must be true or false.");
      return { country_code: countryCode, state_code: stateCode, city_code: cityCode, exception_date: date,
        is_working_day: entry.is_working_day === true, exception_name: name, created_by: user.id };
    });
    const exceptionResult = await service.from("surprise_delivery_calendar_exceptions")
      .upsert(rows, { onConflict: "country_code,state_code,city_code,exception_date" });
    if (exceptionResult.error) throw new Error("Public holidays and calendar exceptions could not be saved.");
  }

  const audit = await service.from("surprise_delivery_policy_audit").insert({
    country_code: countryCode, actor_user_id: user.id, action: "calendar_updated",
    previous_values: previous.data ?? {}, new_values: saved.data, reason,
  });
  if (audit.error) throw new Error("The calendar was saved but its audit record could not be written. Contact platform operations.");
  return successResponse({ schedule: saved.data }, "Local delivery calendar updated within your authorised scope.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-surprise-delivery-calendar", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
