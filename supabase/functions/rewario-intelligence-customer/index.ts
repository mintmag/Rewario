/**
 * Rewario Intelligence — authenticated customer task gateway.
 *
 * The endpoint routes supported requests and delegates to existing domain
 * functions. It does not query business tables or mutate domain state.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getBearerToken } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient, getSupabaseEnvironment } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, forbiddenResponse, serviceUnavailableResponse, successResponse } from "../_shared/response.ts";
import { isCustomerIntelligenceActor } from "../_shared/intelligence-core.ts";
import { routeRewarioIntelligenceRequest } from "../_shared/intelligence-router.ts";
import { extractConciergeAdvice, shapeSentGiftHistory, shapeValueServiceHistory } from "../_shared/intelligence-customer.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "rewario-intelligence-customer", limit: 20, windowSeconds: 900 };
const UPSTREAM_TIMEOUT_MS = 8000;

async function callExistingCustomerService(
  functionName: string,
  method: "GET" | "POST",
  token: string,
  body?: Record<string, unknown>,
  query = "",
): Promise<unknown> {
  const environment = getSupabaseEnvironment();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(
      environment.url + "/functions/v1/" + functionName + query,
      {
        method,
        headers: {
          Authorization: "Bearer " + token,
          apikey: environment.anonKey,
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
        signal: controller.signal,
      },
    );
    if (!response.ok) throw new Error("The existing Rewario service is unavailable.");
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  if (!isCustomerIntelligenceActor(user.app_metadata)) {
    return forbiddenResponse("Customer Intelligence is available through the customer experience only.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  }

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  let body: Record<string, unknown>;
  try {
    body = await parseJsonRequest(request, 2 * 1024);
    assertObject(body);
    if (Object.keys(body).some((key) => key !== "request_text")) {
      throw new ValidationError("Only request_text is accepted.");
    }
    if (typeof body.request_text !== "string" || !body.request_text.trim() || body.request_text.length > 500) {
      throw new ValidationError("Enter a request of up to 500 characters.");
    }
  } catch (error) {
    if (error instanceof ValidationError) {
      return badRequestResponse(error.message, { requestId: context.requestId });
    }
    throw error;
  }

  const decision = routeRewarioIntelligenceRequest({
    requestText: body.request_text,
    actorType: "customer",
    authorizationVerified: true,
    scopeVerified: true,
  });

  if (decision.status !== "routed") {
    return successResponse({ decision }, "Your request has been safely assessed.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  }

  const token = getBearerToken(request);
  try {
    if (decision.task.key === "gift_guidance" || decision.task.key === "surprise_guidance") {
      const mode = decision.task.key === "gift_guidance" ? "digital_gift" : "physical_surprise";
      const upstream = await callExistingCustomerService(
        "rewario-concierge",
        "POST",
        token,
        { mode, request_text: body.request_text },
      );
      return successResponse({
        decision,
        source: "rewario-concierge",
        advice: extractConciergeAdvice(upstream),
      }, "Your Rewario Intelligence guidance is ready.", {
        requestId: context.requestId,
        cacheControl: "no-store",
      });
    }

    if (decision.task.key === "gift_status_explanation") {
      const upstream = await callExistingCustomerService(
        "list-sent-gifts",
        "GET",
        token,
        undefined,
        "?limit=5&offset=0",
      );
      return successResponse({
        decision,
        source: "list-sent-gifts",
        ...shapeSentGiftHistory(upstream),
      }, "Your gift status information is ready.", {
        requestId: context.requestId,
        cacheControl: "no-store",
      });
    }

    if (decision.task.key === "service_status_explanation") {
      const upstream = await callExistingCustomerService(
        "vtu-history",
        "POST",
        token,
        { page: 1 },
      );
      return successResponse({
        decision,
        source: "vtu-history",
        ...shapeValueServiceHistory(upstream),
      }, "Your value-service transaction information is ready.", {
        requestId: context.requestId,
        cacheControl: "no-store",
      });
    }

    return successResponse({
      decision,
      integration: "not_connected",
      message: "This task is recognised, but its domain service has not yet been connected to the customer Intelligence gateway. The existing Rewario feature remains available.",
    }, "The request was recognised; its service integration is still in progress.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  } catch (error) {
    context.logger.error("Customer Intelligence domain delegation failed.", undefined, {
      task_key: decision.task.key,
      error_name: error instanceof Error ? error.name : "unknown",
    });
    return serviceUnavailableResponse("Rewario could not retrieve that information just now. Please try again.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  }
}, { functionName: "rewario-intelligence-customer", allowedMethods: ["POST"] });

Deno.serve(handler);
