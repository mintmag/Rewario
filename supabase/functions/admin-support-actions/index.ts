import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-support-actions", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
function containsSensitiveSecret(value: string): boolean {
  return /\\b(?:password|passcode|one[- ]time password|otp|cvv|cvc|security code|gift reveal pin|redemption secret)\\s*[:=]/i.test(value)
    || /\\b(?:card number|credit card|debit card)\\s*[:=]/i.test(value);
}
async function hashPayload(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2, "0")).join("");
}

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  let body: Record<string, unknown>;
  try {
    const value = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    body = value as Record<string, unknown>;
  } catch {
    return badRequestResponse("Enter valid support action details.", { requestId: context.requestId });
  }

  const ticketId = typeof body.ticketId === "string" ? body.ticketId : "";
  const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  const actionType = typeof body.actionType === "string" ? body.actionType : "";
  const message = body.message === undefined || body.message === null ? null : typeof body.message === "string" ? body.message.trim() : "";
  const status = body.status === undefined || body.status === null ? null : typeof body.status === "string" ? body.status : "";
  const priority = body.priority === undefined || body.priority === null ? null : typeof body.priority === "string" ? body.priority : "";

  if (!UUID.test(ticketId) || !UUID.test(idempotencyKey) || !DATE.test(expectedUpdatedAt) ||
      Number.isNaN(Date.parse(expectedUpdatedAt)) ||
      !["public_reply","internal_note","status","priority"].includes(actionType) ||
      (["public_reply","internal_note"].includes(actionType) && (!message || message.length<2 || message.length>4000)) ||
      (!["public_reply","internal_note"].includes(actionType) && message!==null) ||
      (message!==null && containsSensitiveSecret(message)) ||
      (actionType==="status" && !["open","assigned","in_progress","waiting_for_customer","waiting_for_internal_team","resolved","closed","reopened"].includes(status||"")) ||
      (actionType!=="status" && status!==null) ||
      (actionType==="priority" && !["low","normal","high","urgent","critical"].includes(priority||"")) ||
      (actionType!=="priority" && priority!==null)) {
    return badRequestResponse("Check the case action and its details. Do not include passwords, one-time codes, card security codes, gift reveal PINs or redemption secrets.", { requestId: context.requestId });
  }

  const canonical = { ticketId, expectedUpdatedAt, actionType, message, status, priority };
  const result = await service.rpc("admin_support_ticket_action_atomic", {
    p_actor_user_id: user.id,
    p_ticket_id: ticketId,
    p_expected_updated_at: expectedUpdatedAt,
    p_idempotency_key: idempotencyKey,
    p_payload_hash: await hashPayload(canonical),
    p_action_type: actionType,
    p_message: message,
    p_status: status,
    p_priority: priority,
    p_request_id: context.requestId,
  });
  if (result.error) {
    const detail = result.error.message || "";
    if (detail.includes("permission") || detail.includes("assigned support workspace")) {
      return new Response(JSON.stringify({ success: false, message: "You are not authorised to manage this support case.", request_id: context.requestId }), {
        status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (detail.includes("changed")) {
      return new Response(JSON.stringify({ success: false, message: "This case has changed. Refresh it before continuing.", request_id: context.requestId }), {
        status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    const lowerDetail = detail.toLowerCase();
    if (lowerDetail.includes("closed") || lowerDetail.includes("cancelled")) {
      return new Response(JSON.stringify({ success: false, message: "This case cannot accept that action.", request_id: context.requestId }), {
        status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    throw new Error("The support action could not be completed.");
  }
  return successResponse(result.data, "Support case updated.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "admin-support-actions", allowedMethods: ["POST"] });

Deno.serve(handler);
