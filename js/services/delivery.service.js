import { getSupabaseClient } from "../supabase.js";
import { getRuntimeConfig } from "../config.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ORDER_REFERENCE = /^[A-Z0-9-]{6,40}$/i;

function assertClientReady() {
  const config = getRuntimeConfig();
  if (!config.supabasePublishableKey) {
    const error = new Error("Delivery updates are not available just yet.");
    error.code = "DELIVERY_SERVICE_NOT_CONFIGURED";
    throw error;
  }
}

async function requireCustomer() {
  assertClientReady();
  const client = getSupabaseClient();
  const { data, error } = await client.auth.getUser();
  if (error || !data?.user?.id) {
    throw new Error("Please sign in to view your Rewario Surprises.");
  }
  return { client, user: data.user };
}

function safeTrackingUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function normaliseOrder(order) {
  return {
    orderId: order.id,
    reference: order.order_reference,
    status: order.order_status,
    createdAt: order.created_at,
  };
}

/** Lists only the signed-in customer's physical Surprise orders. */
export async function listMySurpriseOrders({ limit = 20, offset = 0 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10000) {
    throw new RangeError("Invalid order history page.");
  }
  const { client, user } = await requireCustomer();
  const { data, error } = await client.from("surprise_orders")
    .select("id,order_reference,order_status,created_at")
    .eq("sender_user_id", user.id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);
  if (error) throw new Error("Your Rewario Surprises could not be loaded.");
  return (data || []).map(normaliseOrder);
}

/** Returns customer-safe fulfilment and tracking events for an owned order. */
export async function getSurpriseDeliveryTracking(orderReference) {
  if (typeof orderReference !== "string" || !ORDER_REFERENCE.test(orderReference.trim())) {
    throw new TypeError("Enter a valid Rewario order reference.");
  }
  const { client, user } = await requireCustomer();
  const { data: order, error: orderError } = await client.from("surprise_orders")
    .select("id,order_reference,order_status,created_at")
    .eq("sender_user_id", user.id)
    .eq("order_reference", orderReference.trim().toUpperCase())
    .maybeSingle();
  if (orderError || !order) {
    throw new Error("We could not find that order in your account.");
  }

  const { data: fulfilment, error: fulfilmentError } = await client.from("surprise_fulfilments")
    .select("id,fulfilment_reference,fulfilment_status,scheduled_delivery_at,dispatched_at,delivered_at,created_at")
    .eq("surprise_order_id", order.id)
    .maybeSingle();
  if (fulfilmentError) throw new Error("Delivery progress could not be loaded.");

  if (!fulfilment) {
    return { order: normaliseOrder(order), fulfilment: null, parcels: [], events: [] };
  }

  const { data: parcels, error: parcelError } = await client.from("surprise_delivery_parcels")
    .select("id,parcel_reference,parcel_status,carrier_name,carrier_service,carrier_tracking_reference,tracking_url,dispatched_at,estimated_delivery_at,delivered_at")
    .eq("fulfilment_id", fulfilment.id)
    .order("created_at", { ascending: true });
  if (parcelError) throw new Error("Parcel information could not be loaded.");

  const parcelRows = parcels || [];
  const eventResults = await Promise.all(parcelRows.map(async (parcel) => {
    const { data, error } = await client.from("surprise_delivery_tracking_events")
      .select("id,event_code,event_description,event_location,event_status,occurred_at")
      .eq("parcel_id", parcel.id)
      .order("occurred_at", { ascending: false })
      .limit(50);
    if (error) throw new Error("Delivery updates could not be loaded.");
    return data || [];
  }));

  return {
    order: normaliseOrder(order),
    fulfilment: {
      reference: fulfilment.fulfilment_reference,
      status: fulfilment.fulfilment_status,
      scheduledDeliveryAt: fulfilment.scheduled_delivery_at,
      dispatchedAt: fulfilment.dispatched_at,
      deliveredAt: fulfilment.delivered_at,
    },
    parcels: parcelRows.map((parcel) => ({
      reference: parcel.parcel_reference,
      status: parcel.parcel_status,
      carrier: parcel.carrier_name,
      service: parcel.carrier_service,
      carrierReference: parcel.carrier_tracking_reference,
      trackingUrl: safeTrackingUrl(parcel.tracking_url),
      dispatchedAt: parcel.dispatched_at,
      estimatedDeliveryAt: parcel.estimated_delivery_at,
      deliveredAt: parcel.delivered_at,
    })),
    events: eventResults.flat().sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
      .map((event) => ({
        code: event.event_code,
        description: event.event_description,
        location: event.event_location,
        status: event.event_status,
        occurredAt: event.occurred_at,
      })),
  };
}

export function getDeliveryServiceStatus() {
  return Object.freeze({
    status: "customer_tracking",
    customerTrackingEnabled: true,
    carrierApiIntegrationEnabled: false,
  });
}
