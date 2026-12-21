const delivery = await Deno.readTextFile("js/services/delivery.service.js");
const locations = await Deno.readTextFile("js/services/location.service.js");
const corporate = await Deno.readTextFile("js/services/corporate.service.js");
const regional = await Deno.readTextFile("supabase/functions/regional-support/index.ts");
const config = await Deno.readTextFile("supabase/config.toml");
const campaignEndpoint = await Deno.readTextFile("supabase/functions/corporate-campaigns/index.ts");

Deno.test("delivery tracking is restricted to the authenticated sender", () => {
  for (const token of ['auth.getUser()', 'eq("sender_user_id", user.id)', 'from("surprise_fulfilments")', 'from("surprise_delivery_parcels")', 'from("surprise_delivery_tracking_events")']) {
    if (!delivery.includes(token)) throw new Error("Missing delivery ownership or tracking query: " + token);
  }
  if (delivery.includes("service_role")) throw new Error("Browser delivery service must never use service-role credentials.");
});

Deno.test("customer delivery tracking excludes internal recipient and procurement fields", () => {
  if (/recipient_contact_snapshot|internal_notes|delivery_agent_phone|photo_file_reference/.test(delivery)) {
    throw new Error("Private operational or recipient fields must not be selected for customers.");
  }
  if (!delivery.includes('url.protocol === "https:"')) throw new Error("Carrier links must be restricted to HTTPS.");
});

Deno.test("Nigerian location service reads only active public location records", () => {
  for (const token of ['from("countries")', 'from("states")', 'from("cities")', 'eq("is_active", true)']) {
    if (!locations.includes(token)) throw new Error("Missing active location lookup: " + token);
  }
});

Deno.test("corporate workspace uses member-scoped read access and keeps writes closed", () => {
  if (!corporate.includes('eq("user_id", auth.user.id)') || !corporate.includes('eq("member_status", "active")')) {
    throw new Error("Corporate membership reads are not user scoped.");
  }
  if (!corporate.includes('invokeAuthenticatedFunction("corporate-campaigns"')) throw new Error("Campaign draft service is not connected to its backend.");
  if (!campaignEndpoint.includes('["owner","business_admin","campaign_manager"]')) throw new Error("Campaign creation role allow-list is missing.");
  if (!campaignEndpoint.includes('verification_status !== "verified"')) throw new Error("Campaign creation must require a verified business account.");
  if (!campaignEndpoint.includes('campaign_status: "draft"')) throw new Error("Campaigns must start as unfunded drafts.");
});

Deno.test("regional support publishes only active explicitly public contacts", () => {
  for (const token of ['eq("is_public", true)', 'eq("contact_status", "active")', 'eq("support_enabled", true)', 'eq("region_status", "active")', "requireRateLimit"]) {
    if (!regional.includes(token)) throw new Error("Missing regional support safety control: " + token);
  }
  if (!config.includes("[functions.regional-support]\nverify_jwt = false")) throw new Error("Regional support gateway configuration is missing.");
});
