/**
 * Customer reply API for existing support cases.
 * The authenticated user ID is derived from Supabase Auth, never request data.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "support-ticket-replies", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function containsSensitiveSecret(value: string): boolean {
  return /\b(?:password|passcode|one[- ]time password|otp|cvv|cvc|security code|gift reveal pin|redemption secret)\s*[:=]/i.test(value)
    || /\b(?:card number|credit card|debit card)\s*[:=]/i.test(value);
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const input = await parseJsonRequest(request, 8192);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return badRequestResponse("A valid support reply is required.", { requestId: context.requestId });
  }
  const body = input as Record<string, unknown>;
  if (Object.keys(body).some((key) => !["ticket_id","message"].includes(key))) {
    return badRequestResponse("The request contains unsupported fields.", { requestId: context.requestId });
  }
  const ticketId = body.ticket_id;
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (typeof ticketId !== "string" || !UUID.test(ticketId) || message.length < 2 || message.length > 4000) {
    return badRequestResponse("Enter a valid support case and reply.", { requestId: context.requestId });
  }
  if (containsSensitiveSecret(message)) {
    return badRequestResponse("Do not include passwords, OTPs, card security codes, gift reveal PINs or redemption secrets.", { requestId: context.requestId });
  }

  const result = await service.rpc("reply_to_support_ticket_atomic", {
    p_user_id: user.id,
    p_ticket_id: ticketId,
    p_message: message,
  });
  if (result.error) {
    const code = (result.error as { code?: string }).code;
    if (code === "P0002") return notFoundResponse("Support case not found.", { requestId: context.requestId });
    if (code === "55000") return conflictResponse("This case is closed and cannot receive replies.", { requestId: context.requestId });
    if (code === "22023") return badRequestResponse("The support reply is invalid.", { requestId: context.requestId });
    throw new Error("Your support reply could not be sent.");
  }
  return successResponse(result.data, "Your reply has been added to the support case.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "support-ticket-messages", allowedMethods: ["POST"] });

Deno.serve(handler);
