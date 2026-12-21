import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY = { name: "admin-regional-settings-read", limit: 60, windowSeconds: 900 };
const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_regional_support", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: getUserRateLimitIdentifier(user.id), store: createSupabaseRateLimitStore(service) });

  const [regionsResult, contactsResult] = await Promise.all([
    service.from("regional_operating_settings")
      .select("id,country_code,state_code,city_code,region_name,region_scope,region_status,support_enabled,services_enabled,currency_code,timezone_name,default_language_code,regional_settings,created_at,updated_at")
      .order("country_code").order("region_name").limit(500),
    service.from("regional_support_contacts")
      .select("id,country_code,state_code,city_code,contact_name,contact_role,channel_type,contact_value,display_label,is_public,contact_status,is_primary,is_emergency_contact,display_order,availability_notes,created_at,updated_at")
      .order("country_code").order("display_order").limit(1000),
  ]);
  if (regionsResult.error || contactsResult.error) throw new Error("Regional support settings could not be loaded.");
  const contactsByRegion = new Map<string, number>();
  for (const contact of contactsResult.data || []) {
    const key = [contact.country_code,contact.state_code || "",contact.city_code || ""].join("|");
    contactsByRegion.set(key,(contactsByRegion.get(key)||0)+1);
  }
  const regions = (regionsResult.data || []).map((region) => ({
    ...region,
    contactCount: contactsByRegion.get([region.country_code,region.state_code || "",region.city_code || ""].join("|")) || 0,
  }));
  return successResponse({
    generatedAt: new Date().toISOString(),
    summary: {
      totalRegions: regions.length,
      activeRegions: regions.filter((region) => region.region_status === "active").length,
      supportEnabled: regions.filter((region) => region.support_enabled).length,
      totalContacts: (contactsResult.data || []).length,
    },
    regions,
    contacts: contactsResult.data || [],
  }, "Regional support settings loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-regional-settings", allowedMethods: ["GET"] });
Deno.serve(handler);
