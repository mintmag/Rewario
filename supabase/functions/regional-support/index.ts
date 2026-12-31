import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY = { name: "regional-public-support-lookup", limit: 30, windowSeconds: 600 };
const CODE = /^[A-Z0-9-]{2,16}$/;

function parseLocation(request: Request) {
  const url = new URL(request.url);
  const countryCode = (url.searchParams.get("country") || "NG").trim().toUpperCase();
  const stateCode = (url.searchParams.get("state") || "").trim().toUpperCase();
  const cityCode = (url.searchParams.get("city") || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode) ||
      (stateCode && !CODE.test(stateCode)) ||
      (cityCode && !CODE.test(cityCode)) ||
      (cityCode && !stateCode)) {
    throw Object.assign(new Error("Choose a valid support location."), { status: 400, code: "INVALID_SUPPORT_LOCATION" });
  }
  return { countryCode, stateCode, cityCode };
}

function settingMatches(setting: Record<string, unknown>, stateCode: string, cityCode: string) {
  if (setting.region_scope === "country") return true;
  if (setting.region_scope === "state") return Boolean(stateCode) && setting.state_code === stateCode;
  if (setting.region_scope === "city") return Boolean(stateCode && cityCode) &&
    setting.state_code === stateCode && setting.city_code === cityCode;
  return false;
}

function contactMatches(contact: Record<string, unknown>, activeSettings: Record<string, unknown>[]) {
  return activeSettings.some((setting) => {
    if (setting.region_scope === "country") return !contact.state_code && !contact.city_code;
    if (setting.region_scope === "state") return contact.state_code === setting.state_code && !contact.city_code;
    if (setting.region_scope === "city") return contact.state_code === setting.state_code && contact.city_code === setting.city_code;
    return false;
  });
}

const handler = createEdgeHandler(async (request) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const { countryCode, stateCode, cityCode } = parseLocation(request);
  const { data: settings, error: settingsError } = await service
    .from("regional_operating_settings")
    .select("country_code,state_code,city_code,region_name,region_scope,support_enabled,region_status")
    .eq("country_code", countryCode)
    .eq("support_enabled", true)
    .eq("region_status", "active")
    .limit(100);
  if (settingsError) throw new Error("Regional support is temporarily unavailable.");

  const activeSettings = (settings || []).filter((setting) =>
    settingMatches(setting, stateCode, cityCode)
  );
  if (!activeSettings.length) {
    return successResponse({ location: { countryCode, stateCode: stateCode || null, cityCode: cityCode || null }, contacts: [] }, "No regional support contacts are currently listed.");
  }

  const { data: contacts, error: contactsError } = await service
    .from("regional_support_contacts")
    .select("id,country_code,state_code,city_code,contact_name,contact_role,channel_type,contact_value,display_label,is_primary,is_emergency_contact,display_order,availability_notes")
    .eq("country_code", countryCode)
    .eq("is_public", true)
    .eq("contact_status", "active")
    .order("display_order", { ascending: true })
    .limit(100);
  if (contactsError) throw new Error("Regional support contacts could not be loaded.");

  const visible = (contacts || []).filter((contact) => contactMatches(contact, activeSettings))
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) ||
      Number(a.display_order) - Number(b.display_order))
    .map((contact) => ({
      name: contact.contact_name,
      role: contact.contact_role,
      channel: contact.channel_type,
      value: contact.contact_value,
      label: contact.display_label,
      primary: contact.is_primary,
      emergency: contact.is_emergency_contact,
      availability: contact.availability_notes,
    }));

  return successResponse({
    location: { countryCode, stateCode: stateCode || null, cityCode: cityCode || null },
    contacts: visible,
  }, "Support contacts loaded.");
}, { functionName: "regional-support", allowedMethods: ["GET"] });

Deno.serve(handler);
