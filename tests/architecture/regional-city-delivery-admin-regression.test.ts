import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const migration = await Deno.readTextFile("supabase/migrations/20261226050000_regional_city_delivery_administration.sql");
const calendar = await Deno.readTextFile("supabase/functions/admin-surprise-delivery-calendar/index.ts");
const zones = await Deno.readTextFile("supabase/functions/admin-surprise-delivery-zones/index.ts");
const delivery = await Deno.readTextFile("supabase/functions/_shared/surprise-delivery.ts");
const html = await Deno.readTextFile("admin/surprises.html");
const js = await Deno.readTextFile("admin/surprises.js");

Deno.test("regional admins receive delivery permission without global policy authority", () => {
  assert(migration.includes("VALUES ('regional_admin', 'manage_delivery')"));
  assert(calendar.includes('hasPermission(user.id, "manage_delivery"'));
  assert(calendar.includes('hasRole(user.id, "super_admin"'));
  assert(zones.includes('hasPermission(user.id, "manage_delivery"'));
  assert(zones.includes("outside your authorised administrative scope"));
  assert(zones.includes("hasExactCityAssignment(service, user.id, String(zone.country_code), String(zone.state_code), String(zone.city_code))"));
  assert(!migration.includes("INSERT INTO public.role_permissions (role_key, permission_key)\nVALUES ('regional_admin', 'manage_platform_settings')"));
});

Deno.test("city calendars override the state-wide fallback", () => {
  assert(migration.includes("city_code TEXT NOT NULL DEFAULT '*'"));
  assert(migration.includes("surprise_delivery_schedule_location_uidx"));
  assert(calendar.includes('url.searchParams.get("city_code") || "*"'));
  assert(calendar.includes('onConflict: "country_code,state_code,city_code"'));
  assert(calendar.includes("city_code: cityCode"));
  assert(calendar.includes("hasExactCityAssignment(service, user.id, countryCode, stateCode, cityCode)"));
  assert(calendar.includes('.eq("slug", cityCode).eq("is_active", true)'));
  assert(delivery.includes("city-specific calendar overrides the state-wide fallback"));
  assert(delivery.includes('cityCode === "*"'));
  assert(delivery.includes("statewide operating coverage"));
  assert(delivery.includes("not separate customer launch gates"));
  assert(delivery.includes("schedules.find((row: any) => row.city_code === city.data.slug)"));
  assert(delivery.includes("city-specific exception wins"));
});

Deno.test("regional zone reads are limited to assigned city or state", () => {
  assert(zones.includes("regionalFilter"));
  assert(zones.includes("zone?.state_code !== regionalFilter!.stateCode"));
  assert(zones.includes("zone?.city_code === regionalFilter!.cityCode"));
});

Deno.test("regional delivery tools remain visible when global policy is forbidden", () => {
  assert(html.includes('id="sq-calendar-city"'));
  assert(html.includes('id="sq-zone-load"'));
  assert(js.includes("if(response.status===403)"));
  assert(js.includes("policyForm.hidden=true"));
  assert(js.includes('city_code="+encodeURIComponent(city)'));
  assertEquals(js.includes("policyPanel.hidden=true;\n      return;"), false);
});
