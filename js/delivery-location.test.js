const delivery = await Deno.readTextFile("js/services/delivery.service.js");
const locations = await Deno.readTextFile("js/services/location.service.js");
const corporate = await Deno.readTextFile("js/services/corporate.service.js");
const regional = await Deno.readTextFile("supabase/functions/regional-support/index.ts");
const config = await Deno.readTextFile("supabase/config.toml");
const campaignEndpoint = await Deno.readTextFile("supabase/functions/corporate-campaigns/index.ts");
const pricingEndpoint = await Deno.readTextFile("supabase/functions/admin-pricing/index.ts");
const pricingPage = await Deno.readTextFile("admin/pricing/index.html");
const regionalAdminEndpoint = await Deno.readTextFile("supabase/functions/admin-regional-settings/index.ts");
const regionalAdminPage = await Deno.readTextFile("admin/locations/index.html");
const pricePreviewEndpoint = await Deno.readTextFile("supabase/functions/calculate-order-price/index.ts");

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

Deno.test("corporate workspace uses member-scoped read access and verified draft creation", () => {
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


import { getTravelGiftServiceStatus, validateTravelGiftRequest } from "./services/travel.service.js";
import { getMobilityGiftServiceStatus, validateMobilityGiftRequest } from "./services/mobility.service.js";
import { getGiftCircleServiceStatus } from "./services/gift-circle.service.js";
import { getGiftThisServiceStatus, validateGiftThisRequest } from "./services/gift-this.service.js";
import { getProviderStatus } from "./providers/provider-registry.js";

Deno.test("travel requests are validated and remain disabled until an approved provider is configured", () => {
  if (getTravelGiftServiceStatus().available) throw new Error("Travel gifting must remain closed without provider approval.");
  const future = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const valid = validateTravelGiftRequest({ origin: "Abuja", destination: "Lagos", departureDate: future, passengerName: "Sample Traveller" });
  if (valid.tripType !== "one_way" || valid.passengers !== 1) throw new Error("Travel defaults are incorrect.");
  let rejected = false;
  try { validateTravelGiftRequest({ origin: "Abuja", destination: "Lagos", departureDate: "2026-01-01", passengerName: "Sample Traveller" }); } catch { rejected = true; }
  if (!rejected) throw new Error("Past travel dates must be rejected.");
  if (getProviderStatus("travel").enabled) throw new Error("Travel provider must not be enabled by default.");
});

Deno.test("mobility gift requests validate Nigerian contact and bounded NGN value", () => {
  if (getMobilityGiftServiceStatus().available) throw new Error("Mobility gifting must remain closed without provider approval.");
  const valid = validateMobilityGiftRequest({ recipientPhone: "08012345678", pickupCity: "Abuja", destinationCity: "Kano", amountNaira: 5000 });
  if (valid.recipientPhone !== "+2348012345678") throw new Error("Nigerian recipient number was not normalised.");
  let rejected = false;
  try { validateMobilityGiftRequest({ recipientPhone: "123", pickupCity: "Abuja", destinationCity: "Kano", amountNaira: 100 }); } catch { rejected = true; }
  if (!rejected) throw new Error("Invalid mobility request must be rejected.");
});

Deno.test("Gift Circle remains explicitly deferred", () => {
  if (getGiftCircleServiceStatus().available || getGiftCircleServiceStatus().status !== "deferred") throw new Error("Gift Circle must remain deferred.");
});

Deno.test("product gifting does not proceed without product-restricted redemption support", () => {
  if (getGiftThisServiceStatus().available) throw new Error("Product gifting cannot be enabled before redemption restrictions exist.");
  const id = "123e4567-e89b-42d3-a456-426614174000";
  if (validateGiftThisRequest({ productId: id }).productId !== id) throw new Error("Valid product reference was not preserved.");
  let rejected = false;
  try { validateGiftThisRequest({ productId: "not-a-uuid" }); } catch { rejected = true; }
  if (!rejected) throw new Error("Invalid product reference must be rejected.");
});

Deno.test("admin pricing workspace is protected by the manage_pricing permission", () => {
  if (!pricingEndpoint.includes('"manage_pricing"')) throw new Error("Pricing endpoint permission check is missing.");
  if (!pricingEndpoint.includes('from("pricing_rules")') || !pricingEndpoint.includes('from("pricing_rule_components")')) throw new Error("Pricing endpoint does not load configured rules and components.");
  if (!pricingPage.includes('content="noindex,nofollow,noarchive"')) throw new Error("Admin pricing page must remain private.");
  if (!pricingPage.includes('src="/admin/pricing/pricing.js"')) throw new Error("Admin pricing page entry point is missing.");
});

Deno.test("regional support administration is permission-scoped and uses real schema fields", () => {
  if (!regionalAdminEndpoint.includes('"manage_regional_support"')) throw new Error("Regional support permission check is missing.");
  if (!regionalAdminEndpoint.includes('from("regional_operating_settings")') || !regionalAdminEndpoint.includes('from("regional_support_contacts")')) throw new Error("Regional settings and contacts are not loaded.");
  if (regionalAdminEndpoint.includes("customer_service_whatsapp")) throw new Error("Regional endpoint must not query non-existent legacy contact columns.");
  if (!regionalAdminPage.includes('content="noindex,nofollow,noarchive"')) throw new Error("Regional admin page must remain private.");
});

Deno.test("physical card price preview uses only server-owned prices and sender-owned drafts", () => {
  if (!pricePreviewEndpoint.includes('eq("sender_user_id", user.id)')) throw new Error("Price preview must be restricted to the order sender.");
  if (!pricePreviewEndpoint.includes('order.order_status !== "draft"') || !pricePreviewEndpoint.includes('order.payment_status !== "unpaid"')) throw new Error("Price preview must only apply to unpaid order drafts.");
  if (!pricePreviewEndpoint.includes("calculateSurpriseCardPrice") || !pricePreviewEndpoint.includes("SURPRISE_PRICE_COMPONENTS")) throw new Error("Trusted price calculation engine is not connected.");
  if (pricePreviewEndpoint.includes("body.total_amount_minor") || pricePreviewEndpoint.includes("body.price")) throw new Error("Client-submitted prices must never be trusted.");
  const priceConfigStart = config.indexOf("[functions.calculate-order-price]");
  if (priceConfigStart < 0 || !config.slice(priceConfigStart, priceConfigStart + 100).includes("verify_jwt = true")) throw new Error("Price preview endpoint must require JWT authentication.");
});
