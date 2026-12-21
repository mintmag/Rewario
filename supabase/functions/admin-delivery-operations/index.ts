/**
 * Permission-protected, read-only fulfilment and parcel operations queue.
 * Excludes recipient identities, addresses, contact details, private notes,
 * supplier procurement information and payment-provider references.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-delivery-operations-read", limit: 60, windowSeconds: 900 };
const STATUSES = new Set([
  "pending", "stock_check", "procurement_required", "awaiting_production",
  "awaiting_packaging", "ready_for_dispatch", "dispatched", "partially_delivered",
  "delivered", "delivery_failed", "returned", "cancelled", "on_hold",
]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_delivery", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit") ?? "25";
  const rawOffset = url.searchParams.get("offset") ?? "0";
  const status = url.searchParams.get("status") ?? "all";
  const limit = Number(rawLimit);
  const offset = Number(rawOffset);
  if (!/^\d{1,2}$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      !/^\d{1,7}$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset < 0 ||
      (status !== "all" && !STATUSES.has(status))) {
    return badRequestResponse("The requested delivery filter or page is invalid.", { requestId: context.requestId });
  }

  const result = await service.from("surprise_fulfilments")
    .select(
      "id,fulfilment_reference,fulfilment_status,sourcing_method,scheduled_dispatch_at,scheduled_delivery_at,ready_for_dispatch_at,dispatched_at,delivered_at,created_at,surprise_orders!inner(order_reference,order_type,payment_status),surprise_delivery_parcels(id,parcel_reference,parcel_status,carrier_name,carrier_service,carrier_tracking_reference,dispatched_at,estimated_delivery_at,delivered_at)",
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1)
    .then(async (query) => status === "all" ? query : await service.from("surprise_fulfilments")
      .select(
        "id,fulfilment_reference,fulfilment_status,sourcing_method,scheduled_dispatch_at,scheduled_delivery_at,ready_for_dispatch_at,dispatched_at,delivered_at,created_at,surprise_orders!inner(order_reference,order_type,payment_status),surprise_delivery_parcels(id,parcel_reference,parcel_status,carrier_name,carrier_service,carrier_tracking_reference,dispatched_at,estimated_delivery_at,delivered_at)",
        { count: "exact" },
      )
      .eq("fulfilment_status", status)
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1));

  if (result.error) throw new Error("Delivery operations could not be loaded.");
  const rows = (result.data ?? []).map((row) => {
    const order = Array.isArray(row.surprise_orders) ? row.surprise_orders[0] : row.surprise_orders;
    return {
      fulfilment_reference: row.fulfilment_reference,
      fulfilment_status: row.fulfilment_status,
      sourcing_method: row.sourcing_method,
      scheduled_dispatch_at: row.scheduled_dispatch_at,
      scheduled_delivery_at: row.scheduled_delivery_at,
      ready_for_dispatch_at: row.ready_for_dispatch_at,
      dispatched_at: row.dispatched_at,
      delivered_at: row.delivered_at,
      created_at: row.created_at,
      order: order ? {
        order_reference: order.order_reference,
        order_type: order.order_type,
        payment_status: order.payment_status,
      } : null,
      parcels: (Array.isArray(row.surprise_delivery_parcels) ? row.surprise_delivery_parcels : [])
        .map((parcel: Record<string, unknown>) => ({
          parcel_reference: parcel.parcel_reference,
          parcel_status: parcel.parcel_status,
          carrier_name: parcel.carrier_name,
          carrier_service: parcel.carrier_service,
          carrier_tracking_reference: parcel.carrier_tracking_reference,
          dispatched_at: parcel.dispatched_at,
          estimated_delivery_at: parcel.estimated_delivery_at,
          delivered_at: parcel.delivered_at,
        })),
    };
  });
  const total = result.count ?? 0;
  return successResponse({
    fulfilments: rows,
    page: { limit, offset, total, has_more: offset + rows.length < total },
    filters: { status },
  }, "Delivery operations queue loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-delivery-operations", allowedMethods: ["GET"] });

Deno.serve(handler);
