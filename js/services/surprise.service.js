import { invokeAuthenticatedFunction } from "./edge-functions.js";
import { getRuntimeConfig } from "../config.js";
import { createIdempotencyKey } from "./payment-contract.js";

export async function quoteSurpriseDelivery(state, city) {
  const cleanState = String(state ?? "").trim();
  const cleanCity = String(city ?? "").trim();
  if (!cleanState || !cleanCity) throw new Error("Enter the recipient's state and city to check delivery.");
  return invokeAuthenticatedFunction("quote-surprise-delivery", {
    country_code: "NG",
    state: cleanState,
    city: cleanCity,
  });
}

export function newSurpriseOrderIdempotencyKey() {
  return createIdempotencyKey("rewario-surprise-card");
}

export async function listPhysicalCardCatalogue() {
  const config = getRuntimeConfig();
  const origin = new URL(config.supabaseUrl);
  if (origin.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(origin.hostname)) {
    throw new Error("The Rewario catalogue connection is not secure.");
  }
  const response = await fetch(new URL("/functions/v1/list-physical-card-catalogue", origin.origin), {
    method: "GET",
    headers: { apikey: config.supabasePublishableKey, Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
  });
  let payload;
  try { payload = await response.json(); } catch {
    throw new Error("The physical card catalogue returned an unreadable response.");
  }
  if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.designs) ||
      !Array.isArray(payload?.data?.print_options) || !Array.isArray(payload?.data?.packaging_options)) {
    throw new Error(payload?.message || "The physical card collection is not available yet.");
  }
  return payload.data;
}

export async function createPhysicalCardOrderDraft(input, idempotencyKey = newSurpriseOrderIdempotencyKey()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Physical card order details are required.");
  }
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 16) {
    throw new TypeError("A valid order idempotency key is required.");
  }
  const payload = {
    order_type: "card_only",
    recipient_name: String(input.recipientName ?? "").trim(),
    recipient_phone: String(input.recipientPhone ?? "").trim(),
    delivery_state: String(input.deliveryState ?? "").trim(),
    delivery_city: String(input.deliveryCity ?? "").trim(),
    delivery_address: String(input.deliveryAddress ?? "").trim(),
    card_message: String(input.cardMessage ?? "").trim(),
    recipient_contact_preference: input.recipientContactPreference ?? "no_advance_call",
    recipient_contact_authorised: input.recipientContactAuthorised === true,
    preserve_surprise: input.preserveSurprise !== false,
    reveal_sender_identity: input.revealSenderIdentity !== false,
  };
  const optionalFields = {
    recipient_email: input.recipientEmail,
    recipient_whatsapp: input.recipientWhatsapp,
    delivery_area: input.deliveryArea,
    delivery_landmark: input.deliveryLandmark,
    delivery_instructions: input.deliveryInstructions,
    card_design_id: input.cardDesignId,
    card_sender_display_name: input.cardSenderDisplayName,
    card_recipient_display_name: input.cardRecipientDisplayName,
    print_option_id: input.printOptionId,
  };
  for (const [key, value] of Object.entries(optionalFields)) {
    if (typeof value === "string" && value.trim()) payload[key] = value.trim();
  }
  return invokeAuthenticatedFunction("create-surprise-order", payload, idempotencyKey);
}


export async function calculatePhysicalCardPricePreview(orderId) {
  if (typeof orderId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
    throw new TypeError("A valid physical card order is required.");
  }
  return invokeAuthenticatedFunction("calculate-order-price", { order_id: orderId });
}

export async function createPhysicalProductOrderDraft(input, productLines, idempotencyKey = newSurpriseOrderIdempotencyKey()) {
  if (!input || typeof input !== "object" || !Array.isArray(productLines) || !productLines.length) {
    throw new TypeError("Choose at least one physical item to add to the mandatory Rewario card.");
  }
  const payload = {
    order_type: "product_plus_card",
    product_lines: productLines,
    recipient_name: String(input.recipientName ?? "").trim(),
    recipient_phone: String(input.recipientPhone ?? "").trim(),
    delivery_state: String(input.deliveryState ?? "").trim(),
    delivery_city: String(input.deliveryCity ?? "").trim(),
    delivery_address: String(input.deliveryAddress ?? "").trim(),
    card_message: String(input.cardMessage ?? "").trim(),
    card_design_id: input.cardDesignId,
    print_option_id: input.printOptionId,
    recipient_contact_preference: input.recipientContactPreference ?? "no_advance_call",
    recipient_contact_authorised: input.recipientContactAuthorised === true,
    preserve_surprise: input.preserveSurprise !== false,
    reveal_sender_identity: input.revealSenderIdentity !== false,
  };
  const optionalFields = {
    recipient_email: input.recipientEmail,
    recipient_whatsapp: input.recipientWhatsapp,
    delivery_area: input.deliveryArea,
    delivery_landmark: input.deliveryLandmark,
    delivery_instructions: input.deliveryInstructions,
    card_sender_display_name: input.cardSenderDisplayName,
    card_recipient_display_name: input.cardRecipientDisplayName,
  };
  for (const [key, value] of Object.entries(optionalFields)) {
    if (typeof value === "string" && value.trim()) payload[key] = value.trim();
  }
  return invokeAuthenticatedFunction("create-surprise-product-order", payload, idempotencyKey);
}
