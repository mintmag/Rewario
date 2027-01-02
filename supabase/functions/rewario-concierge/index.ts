/**
 * Rewario Concierge — secure, catalogue-aware advisory endpoint.
 * No provider API is required. It never creates orders or payments.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, forbiddenResponse, serviceUnavailableResponse, successResponse } from "../_shared/response.ts";
import { authorizeIntelligenceTask, isCustomerIntelligenceActor, IntelligencePolicyError } from "../_shared/intelligence-core.ts";
import { buildConciergeAdvice, ConciergeValidationError, parseConciergeInput, type ConciergeInventory } from "../_shared/concierge.ts";

const POLICY: RateLimitPolicy = { name: "rewario-concierge", limit: 20, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  // The user object comes from Supabase Auth getUser(), not browser claims.
  // Customer Concierge is intentionally unavailable to explicitly privileged
  // app roles; user_metadata is not used because users can edit it themselves.
  if (!isCustomerIntelligenceActor(user.app_metadata)) {
    return forbiddenResponse("This Concierge is available through the customer experience only.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  let input;
  try {
    input = parseConciergeInput(await parseJsonRequest(request, 8 * 1024));
  } catch (error) {
    if (error instanceof ConciergeValidationError) {
      return badRequestResponse(error.message, { requestId: context.requestId });
    }
    throw error;
  }

  try {
    authorizeIntelligenceTask({
      taskKey: input.mode === "digital_gift" ? "gift_guidance" : "surprise_guidance",
      actorType: "customer",
      authorizationVerified: true,
      // This endpoint reads public catalogue counts only, never customer records.
      scopeVerified: true,
    });
  } catch (error) {
    if (error instanceof IntelligencePolicyError) {
      return forbiddenResponse(error.message, { requestId: context.requestId, cacheControl: "no-store" });
    }
    throw error;
  }

  const now = new Date().toISOString();
  const counts = await Promise.all([
    service.from("marketplace_products").select("id,category:marketplace_categories!inner(id)", { count: "exact", head: true })
      .eq("product_status", "published").eq("is_marketplace_eligible", true).eq("category.is_active", true),
    service.from("gift_card_designs").select("id", { count: "exact", head: true })
      .contains("supported_contexts", ["physical_surprise"])
      .eq("is_active", true).eq("publication_status", "published")
      .or(`available_from.is.null,available_from.lte.${now}`)
      .or(`available_until.is.null,available_until.gt.${now}`),
    service.from("surprise_print_options").select("id,specification:surprise_print_specifications!inner(id)", { count: "exact", head: true })
      .eq("country_code", "NG").eq("currency_code", "NGN")
      .eq("is_customer_selectable", true).eq("is_temporarily_unavailable", false)
      .eq("is_active", true).eq("specification.is_active", true)
      .eq("specification.production_ready", true)
      .or(`available_from.is.null,available_from.lte.${now}`)
      .or(`available_until.is.null,available_until.gt.${now}`),
    service.from("surprise_packaging_options").select("id", { count: "exact", head: true })
      .eq("country_code", "NG").eq("currency_code", "NGN")
      .eq("supports_card_only_orders", true).eq("is_active", true)
      .or(`available_from.is.null,available_from.lte.${now}`)
      .or(`available_until.is.null,available_until.gt.${now}`),
  ]);

  if (counts.some((result) => result.error)) {
    return serviceUnavailableResponse("Rewario could not verify the current catalogue. Please try again.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  const inventory: ConciergeInventory = {
    publishedMarketplaceProducts: counts[0].count ?? 0,
    publishedPhysicalCardDesigns: counts[1].count ?? 0,
    availablePhysicalPrintOptions: (counts[1].count ?? 0) > 0 ? (counts[2].count ?? 0) : 0,
    availablePhysicalPackagingOptions: counts[3].count ?? 0,
  };
  const advice = buildConciergeAdvice(input, inventory);
  return successResponse(advice, "Your Rewario Concierge guidance is ready.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "rewario-concierge", allowedMethods: ["POST"] });

Deno.serve(handler);
