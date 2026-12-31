import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "supplier-procurement-acknowledge", limit: 12, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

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
    return badRequestResponse("Enter valid purchase-order acknowledgement details.", { requestId: context.requestId });
  }

  const supplierId = typeof body.supplierId === "string" ? body.supplierId : "";
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  const supplierReference = body.supplierReference === undefined || body.supplierReference === null
    ? null : typeof body.supplierReference === "string" ? body.supplierReference.trim() : "";
  const expectedDeliveryAt = body.expectedDeliveryAt === undefined || body.expectedDeliveryAt === null
    ? null : typeof body.expectedDeliveryAt === "string" ? body.expectedDeliveryAt : "";

  if (!UUID.test(supplierId) || !UUID.test(orderId) || !UUID.test(idempotencyKey) ||
      !DATE.test(expectedUpdatedAt) || Number.isNaN(Date.parse(expectedUpdatedAt)) ||
      (supplierReference !== null && (supplierReference.length < 1 || supplierReference.length > 100)) ||
      (expectedDeliveryAt !== null && (!DATE.test(expectedDeliveryAt) || Number.isNaN(Date.parse(expectedDeliveryAt))))) {
    return badRequestResponse("Check the purchase order, reference and expected delivery date.", { requestId: context.requestId });
  }

  const canonical = { supplierId, orderId, expectedUpdatedAt, supplierReference, expectedDeliveryAt };
  const payloadHash = await hashPayload(canonical);
  const result = await service.rpc("acknowledge_supplier_procurement_order_atomic", {
    p_actor_user_id: user.id,
    p_supplier_id: supplierId,
    p_order_id: orderId,
    p_expected_updated_at: expectedUpdatedAt,
    p_idempotency_key: idempotencyKey,
    p_payload_hash: payloadHash,
    p_supplier_reference: supplierReference,
    p_expected_delivery_at: expectedDeliveryAt,
    p_request_id: context.requestId,
  });
  if (result.error) {
    const message = result.error.message || "";
    if (message.includes("not authorised") || message.includes("required")) {
      return new Response(JSON.stringify({ success: false, message: "You are not authorised to acknowledge this purchase order.", request_id: context.requestId }), {
        status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (message.includes("changed")) {
      return new Response(JSON.stringify({ success: false, message: "This purchase order has changed. Refresh it and try again.", request_id: context.requestId }), {
        status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    throw new Error("The purchase order could not be acknowledged.");
  }
  return successResponse(result.data, "Purchase order acknowledged.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "supplier-procurement-acknowledge", allowedMethods: ["POST"] });

Deno.serve(handler);
