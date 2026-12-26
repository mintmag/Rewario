import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { resolveGiftRecipientRedemptionRegion } from "../_shared/gift-redemption-coverage.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "gift-redemption-location-check", limit: 30, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const body = await parseJsonRequest(request, 8 * 1024);
  const region = await resolveGiftRecipientRedemptionRegion(service, {
    countryCode: body.country_code,
    state: body.state,
    city: body.city,
  });
  return successResponse({
    available: region.networkAvailable,
    local_available: region.localAvailable,
    network_available: region.networkAvailable,
    country_code: region.countryCode,
    state_code: region.stateCode,
    state_name: region.stateName,
    city_name: region.cityName,
    eligible_merchant_locations: region.localMerchantLocationCount,
    network_merchant_locations: region.networkMerchantLocationCount,
    eligible_partner_services: region.localPartnerServiceCount,
    network_partner_services: region.networkPartnerServiceCount,
  }, region.localAvailable ? "Nearby eligible merchants or partner services are available; the wider network is also available." : "No nearby eligible merchant or partner service was found; the recipient can redeem through another eligible location in the active Rewario network.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "check-gift-redemption-coverage", allowedMethods: ["POST"] });

Deno.serve(handler);
