/**
 * Rewario authenticated customer support case API.
 * Customer identity is always taken from the verified Supabase JWT.
 * The service-role client is used only after that verification and every
 * customer query is explicitly constrained to the verified user ID.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, createdResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "support-tickets", limit: 20, windowSeconds: 900 };
const CATEGORIES = new Set([
  "account","payments","airtime_data","bill_payments","digital_gifts",
  "physical_surprises","marketplace","delivery","rewards","referrals",
  "travel","mobility","merchant","partner","corporate_gifting",
  "technical","complaint","suggestion","other",
]);
const CHANNELS = new Set(["in_app","whatsapp","phone","email","other"]);
const ENTITY_TYPES = new Set([
  "transaction","payment","gift","redemption","surprise_order","delivery",
  "airtime","data","bill_payment","marketplace_order","corporate_campaign",
]);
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

  if (request.method === "GET") {
    const url = new URL(request.url);
    const limitRaw = url.searchParams.get("limit") ?? "20";
    const offsetRaw = url.searchParams.get("offset") ?? "0";
    const limit = Number(limitRaw);
    const offset = Number(offsetRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
        !Number.isInteger(offset) || offset < 0 || offset > 10000) {
      return badRequestResponse("Invalid support case page.", { requestId: context.requestId });
    }

    const result = await service.from("support_tickets")
      .select("id,ticket_reference,ticket_category,subject,priority,ticket_status,related_entity_type,related_entity_id,first_response_at,resolved_at,created_at,updated_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (result.error) throw new Error("Support cases could not be loaded.");
    const tickets = result.data ?? [];
    const ids = tickets.map((ticket: { id: string }) => ticket.id);
    let messages: Record<string, unknown>[] = [];
    if (ids.length) {
      const messageResult = await service.from("support_ticket_messages")
        .select("id,ticket_id,sender_type,message_type,message_body,created_at")
        .in("ticket_id", ids)
        .eq("is_internal_note", false)
        .order("created_at", { ascending: true });
      if (messageResult.error) throw new Error("Support replies could not be loaded.");
      messages = messageResult.data ?? [];
    }
    const byTicket = new Map<string, Record<string, unknown>[]>();
    for (const message of messages) {
      const key = String(message.ticket_id);
      const list = byTicket.get(key) ?? [];
      list.push(message);
      byTicket.set(key, list);
    }
    return successResponse({
      tickets: tickets.map((ticket: { id: string }) => ({
        ...ticket,
        messages: byTicket.get(ticket.id) ?? [],
      })),
      pagination: { limit, offset, returned: tickets.length, has_more: tickets.length === limit },
    }, "Support cases loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const input = await parseJsonRequest(request, 8192);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return badRequestResponse("A valid support case is required.", { requestId: context.requestId });
  }
  const body = input as Record<string, unknown>;
  const allowed = new Set(["category","subject","message","related_entity_type","related_entity_id","preferred_contact_channel"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return badRequestResponse("The request contains unsupported fields.", { requestId: context.requestId });
  }
  const category = typeof body.category === "string" ? body.category : "";
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const channel = body.preferred_contact_channel === undefined ? "in_app" : body.preferred_contact_channel;
  const entityType = body.related_entity_type ?? null;
  const entityId = body.related_entity_id ?? null;

  if (!CATEGORIES.has(category) || subject.length < 4 || subject.length > 120 ||
      message.length < 10 || message.length > 4000 ||
      typeof channel !== "string" || !CHANNELS.has(channel) ||
      (entityType === null) !== (entityId === null) ||
      (entityType !== null && (typeof entityType !== "string" || !ENTITY_TYPES.has(entityType))) ||
      (entityId !== null && (typeof entityId !== "string" || !UUID.test(entityId)))) {
    return badRequestResponse("Check the category, subject, message and optional transaction reference.", { requestId: context.requestId });
  }
  if (containsSensitiveSecret(message)) {
    return badRequestResponse("For your security, do not include passwords, OTPs, card security codes, gift reveal PINs or redemption secrets. Remove that information and submit again.", { requestId: context.requestId });
  }

  const created = await service.rpc("create_support_ticket_atomic", {
    p_user_id: user.id,
    p_category: category,
    p_subject: subject,
    p_message: message,
    p_related_entity_type: entityType,
    p_related_entity_id: entityId,
    p_preferred_contact_channel: channel,
  });
  if (created.error) {
    const code = (created.error as { code?: string }).code;
    if (code === "22023") return badRequestResponse("The support case details are invalid.", { requestId: context.requestId });
    throw new Error("Your support case could not be created.");
  }
  return createdResponse(created.data, "Your support case has been received.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "support-tickets", allowedMethods: ["GET","POST"] });

Deno.serve(handler);
