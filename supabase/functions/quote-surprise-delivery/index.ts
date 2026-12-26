import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { resolveSurpriseDeliveryQuote } from "../_shared/surprise-delivery.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "surprise-delivery-quote", limit: 20, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const body = await parseJsonRequest(request, 8 * 1024);
  const quote = await resolveSurpriseDeliveryQuote(service, {
    countryCode: body.country_code ?? "NG",
    state: body.state,
    city: body.city,
  });
  return successResponse(quote, "Surprises delivery availability checked.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "quote-surprise-delivery", allowedMethods: ["POST"] });

Deno.serve(handler);
