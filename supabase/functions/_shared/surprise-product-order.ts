/**
 * Rewario Surprises — product-inclusive order draft contract.
 *
 * The browser submits only public product IDs and quantities. Supplier offer
 * IDs, supplier identity, costs and all prices are resolved by trusted server
 * code. Full-order pricing and payment remain separate release-gated steps.
 */
import {
  assertAllowedKeys,
  assertObject,
  optionalEmail,
  optionalPhoneNumber,
  optionalString,
  optionalUuid,
  requiredPhoneNumber,
  requiredString,
  ValidationError,
} from "./validation.ts";

export interface SurpriseProductLineInput {
  productId: string;
  quantity: number;
}

export interface SurpriseProductOrderInput {
  orderType: "product_only" | "product_plus_card";
  productLines: SurpriseProductLineInput[];
  recipientName: string;
  recipientPhone: string;
  recipientEmail?: string;
  recipientWhatsapp?: string;
  deliveryState: string;
  deliveryCity: string;
  deliveryArea?: string;
  deliveryAddress: string;
  deliveryLandmark?: string;
  deliveryInstructions?: string;
  preferredDeliveryDate?: string;
  recipientContactPreference: "no_advance_call" | "discreet_availability_call" | "delivery_coordination_call";
  recipientContactAuthorised: boolean;
  preserveSurprise: boolean;
  revealSenderIdentity: boolean;
  cardDesignId?: string;
  printOptionId?: string;
  cardMessage?: string;
  cardSenderDisplayName?: string;
  cardRecipientDisplayName?: string;
}

const ALLOWED_KEYS = [
  "order_type", "product_lines", "recipient_name", "recipient_phone",
  "recipient_email", "recipient_whatsapp", "delivery_state", "delivery_city",
  "delivery_area", "delivery_address", "delivery_landmark",
  "delivery_instructions", "preferred_delivery_date",
  "recipient_contact_preference", "recipient_contact_authorised",
  "preserve_surprise", "reveal_sender_identity", "card_design_id",
  "print_option_id", "card_message", "card_sender_display_name",
  "card_recipient_display_name",
] as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseSurpriseProductOrderInput(value: unknown, nowMs = Date.now()): SurpriseProductOrderInput {
  assertObject(value);
  assertAllowedKeys(value, ALLOWED_KEYS);

  const orderType = requiredString(value, "order_type", { maxLength: 32 });
  if (orderType !== "product_plus_card") {
    throw new ValidationError("Choose a supported Rewario Surprises order type.");
  }

  const rawLines = value.product_lines;
  if (!Array.isArray(rawLines) || rawLines.length < 1 || rawLines.length > 10) {
    throw new ValidationError("Select between one and ten products.");
  }

  const seen = new Set<string>();
  const productLines: SurpriseProductLineInput[] = rawLines.map((line, index) => {
    if (!line || typeof line !== "object" || Array.isArray(line)) {
      throw new ValidationError("A selected product line is invalid.", [{ path: `product_lines.${index}`, message: "Use a product ID and quantity." }]);
    }
    const record = line as Record<string, unknown>;
    if (Object.keys(record).some((key) => !["product_id", "quantity"].includes(key)) ||
        !Object.prototype.hasOwnProperty.call(record, "product_id") ||
        !Object.prototype.hasOwnProperty.call(record, "quantity")) {
      throw new ValidationError("A selected product line contains unsupported fields.", [{ path: `product_lines.${index}`, message: "Only product_id and quantity are accepted." }]);
    }
    const productId = typeof record.product_id === "string" ? record.product_id.trim().toLowerCase() : "";
    const quantity = record.quantity;
    if (!UUID_PATTERN.test(productId)) {
      throw new ValidationError("A selected product ID is invalid.", [{ path: `product_lines.${index}.product_id`, message: "Select a valid catalogue product." }]);
    }
    if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > 100) {
      throw new ValidationError("A selected product quantity is invalid.", [{ path: `product_lines.${index}.quantity`, message: "Quantity must be a whole number from 1 to 100." }]);
    }
    if (seen.has(productId)) {
      throw new ValidationError("Each product may appear only once in the order.", [{ path: `product_lines.${index}.product_id`, message: "Combine quantities for duplicate products." }]);
    }
    seen.add(productId);
    return { productId, quantity: quantity as number };
  });

  const recipientContactPreference = optionalString(value, "recipient_contact_preference", { maxLength: 40 }) ?? "no_advance_call";
  if (!["no_advance_call", "discreet_availability_call", "delivery_coordination_call"].includes(recipientContactPreference)) {
    throw new ValidationError("Invalid recipient contact preference.");
  }
  const contactAuthorised = value.recipient_contact_authorised === true;
  if (value.recipient_contact_authorised !== undefined && typeof value.recipient_contact_authorised !== "boolean") {
    throw new ValidationError("Recipient contact authorisation must be a boolean.");
  }
  if (recipientContactPreference !== "no_advance_call" && !contactAuthorised) {
    throw new ValidationError("Recipient contact requires explicit authorisation.", [
      { path: "recipient_contact_authorised", message: "Obtain permission before requesting a recipient call." },
    ]);
  }

  const preferredDate = optionalString(value, "preferred_delivery_date", { maxLength: 10 });
  if (preferredDate !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(preferredDate)) {
      throw new ValidationError("Enter a valid preferred delivery date.");
    }
    const parsed = Date.parse(preferredDate + "T00:00:00Z");
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== preferredDate ||
        parsed < Date.parse(new Date(nowMs).toISOString().slice(0, 10) + "T00:00:00Z")) {
      throw new ValidationError("Preferred delivery date must be today or a future date.");
    }
  }

  const booleanValue = (key: string, fallback: boolean): boolean => {
    const candidate = value[key];
    if (candidate === undefined) return fallback;
    if (typeof candidate !== "boolean") throw new ValidationError("Invalid boolean setting.", [{ path: key, message: "Use true or false." }]);
    return candidate;
  };

  const cardDesignId = optionalUuid(value, "card_design_id");
  const printOptionId = optionalUuid(value, "print_option_id");
  const cardMessage = optionalString(value, "card_message", { maxLength: 5000 });
  const cardSenderDisplayName = optionalString(value, "card_sender_display_name", { maxLength: 120 });
  const cardRecipientDisplayName = optionalString(value, "card_recipient_display_name", { maxLength: 120 });
  if (!cardDesignId || !printOptionId || !cardMessage || cardMessage.trim().length < 2) {
    throw new ValidationError("Every Rewario Surprises product order must include a designed, printed and personalised Rewario card.", [
      { path: "card_design_id", message: "Choose the mandatory physical Rewario card design." },
      { path: "print_option_id", message: "Choose the mandatory card size, paper and finish." },
      { path: "card_message", message: "A personal message is required inside the physical card." },
    ]);
  }

  return {
    orderType,
    productLines,
    recipientName: requiredString(value, "recipient_name", { maxLength: 120 }),
    recipientPhone: requiredPhoneNumber(value, "recipient_phone"),
    recipientEmail: optionalEmail(value, "recipient_email"),
    recipientWhatsapp: optionalPhoneNumber(value, "recipient_whatsapp"),
    deliveryState: requiredString(value, "delivery_state", { maxLength: 100 }),
    deliveryCity: requiredString(value, "delivery_city", { maxLength: 100 }),
    deliveryArea: optionalString(value, "delivery_area", { maxLength: 120 }),
    deliveryAddress: requiredString(value, "delivery_address", { maxLength: 500 }),
    deliveryLandmark: optionalString(value, "delivery_landmark", { maxLength: 200 }),
    deliveryInstructions: optionalString(value, "delivery_instructions", { maxLength: 1000 }),
    preferredDeliveryDate: preferredDate,
    recipientContactPreference: recipientContactPreference as SurpriseProductOrderInput["recipientContactPreference"],
    recipientContactAuthorised: contactAuthorised,
    preserveSurprise: booleanValue("preserve_surprise", true),
    revealSenderIdentity: booleanValue("reveal_sender_identity", true),
    cardDesignId,
    printOptionId,
    cardMessage,
    cardSenderDisplayName,
    cardRecipientDisplayName,
  };
}
