import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "supplier-procurement-orders", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const url = new URL(request.url);
  const supplierId = url.searchParams.get("supplierId") ?? "";
  if (!UUID.test(supplierId)) {
    return badRequestResponse("Choose a valid supplier account.", { requestId: context.requestId });
  }

  const membership = await service.from("supplier_members")
    .select("id,member_role,membership_status")
    .eq("supplier_id", supplierId)
    .eq("user_id", user.id)
    .eq("membership_status", "active")
    .maybeSingle();

  if (membership.error) throw new Error("Supplier access could not be checked.");
  if (!membership.data) {
    return forbiddenResponse("You do not have access to this supplier account.", { requestId: context.requestId });
  }

  const supplier = await service.from("suppliers")
    .select("id,supplier_status,verification_status,agreement_status")
    .eq("id", supplierId)
    .maybeSingle();

  if (supplier.error) throw new Error("Supplier account status could not be checked.");
  if (!supplier.data || supplier.data.supplier_status !== "active" ||
      supplier.data.verification_status !== "verified" || supplier.data.agreement_status !== "signed") {
    return forbiddenResponse("Procurement orders are available only to active, verified suppliers with a current agreement.", {
      requestId: context.requestId,
    });
  }

  const ordersResult = await service.from("surprise_procurement_orders")
    .select("id,procurement_reference,supplier_reference,procurement_status,currency_code,ordered_at,acknowledged_at,confirmed_at,expected_delivery_at,shipped_at,received_at,created_at,updated_at")
    .eq("supplier_id", supplierId)
    .order("created_at", { ascending: false })
    .limit(50);

  if (ordersResult.error) throw new Error("Supplier purchase orders could not be loaded.");

  const orders = ordersResult.data ?? [];
  const orderIds = orders.map((order) => order.id);
  let items: Record<string, unknown>[] = [];

  if (orderIds.length) {
    const itemResult = await service.from("surprise_procurement_order_items")
      .select("id,procurement_order_id,product_name_snapshot,variant_snapshot,supplier_sku,quantity_ordered,quantity_acknowledged,quantity_shipped,unit_cost_minor,line_total_minor,item_status")
      .in("procurement_order_id", orderIds)
      .order("created_at", { ascending: true });

    if (itemResult.error) throw new Error("Supplier purchase order items could not be loaded.");
    items = (itemResult.data ?? []) as Record<string, unknown>[];
  }

  const itemsByOrder = new Map<string, Record<string, unknown>[]>();
  for (const item of items) {
    const key = String(item.procurement_order_id);
    const current = itemsByOrder.get(key) ?? [];
    current.push({
      id: item.id,
      productName: item.product_name_snapshot,
      variant: item.variant_snapshot,
      supplierSku: item.supplier_sku,
      quantityOrdered: item.quantity_ordered,
      quantityAcknowledged: item.quantity_acknowledged,
      quantityShipped: item.quantity_shipped,
      unitCostMinor: String(item.unit_cost_minor),
      lineTotalMinor: String(item.line_total_minor),
      status: item.item_status,
    });
    itemsByOrder.set(key, current);
  }

  return successResponse({
    supplierId,
    orders: orders.map((order) => ({
      id: order.id,
      reference: order.procurement_reference,
      supplierReference: order.supplier_reference,
      status: order.procurement_status,
      currency: order.currency_code,
      orderedAt: order.ordered_at,
      acknowledgedAt: order.acknowledged_at,
      confirmedAt: order.confirmed_at,
      expectedDeliveryAt: order.expected_delivery_at,
      shippedAt: order.shipped_at,
      receivedAt: order.received_at,
      createdAt: order.created_at,
      updatedAt: order.updated_at,
      items: itemsByOrder.get(order.id) ?? [],
    })),
    hasMore: orders.length === 50,
    capabilities: { submitInvoices: ["owner", "manager"].includes(membership.data.member_role) },
  }, "Supplier purchase orders loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "supplier-procurement-orders", allowedMethods: ["GET"] });

Deno.serve(handler);
