/**
 * Rewario Surprises — card-only physical order request contract.
 *
 * This first customer-facing order contract deliberately activates only
 * card_only. Product procurement and product-plus-card orders remain future
 * capabilities and must not be exposed until their stock/pricing workflows
 * are implemented.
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
  type JsonObject,
  ValidationError,
} from "./validation.ts";

export interface SurpriseCardOrderInput {
  orderType: "card_only";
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
  cardDesign?: { theme: string; palette: string; elements: string[]; heartPlacement: string; flowerPlacement?: string; heartCount: number; roseCount: number; roseScale: number };
  printOptionId?: string;
  cardMessage: string;
  cardSenderDisplayName?: string;
  cardRecipientDisplayName?: string;
}

const ALLOWED_KEYS = [
  "order_type", "recipient_name", "recipient_phone", "recipient_email",
  "recipient_whatsapp", "delivery_state", "delivery_city", "delivery_area",
  "delivery_address", "delivery_landmark", "delivery_instructions",
  "preferred_delivery_date", "recipient_contact_preference",
  "recipient_contact_authorised", "preserve_surprise", "reveal_sender_identity",
  "card_design_id", "card_design", "print_option_id", "card_message", "card_sender_display_name",
  "card_recipient_display_name",
] as const;

export function parseSurpriseCardOrderInput(value: unknown, nowMs = Date.now()): SurpriseCardOrderInput {
  assertObject(value);
  assertAllowedKeys(value, ALLOWED_KEYS);

  const orderType = optionalString(value, "order_type", { maxLength: 32 }) ?? "card_only";
  if (orderType !== "card_only") {
    throw new ValidationError("This Rewario Surprises order type is not available yet.", [
      { path: "order_type", message: "Only personalized physical card delivery is currently available." },
    ]);
  }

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


  let cardDesign: SurpriseCardOrderInput["cardDesign"];
  if (value.card_design !== undefined && value.card_design !== null) {
    const design = value.card_design as JsonObject;
    assertObject(design);
    assertAllowedKeys(design, ["theme","palette","elements","heart_placement","flower_placement","heart_count","rose_count","rose_scale"]);
    const themes = ["romantic","birthday","corporate","celebration","minimal","elegant"];
    const palettes = ["champagne","burgundy","emerald","blush","ivory","midnight","crimson","lavender","ocean","onyx","sage"];
    const allowedElements = ["rose","tulip","sunflower","lily","heart","ribbon","petals","stars","confetti","leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"];
    const heartPlacement = requiredString(design,"heart_placement",{maxLength:24});
    const flowerPlacement = design.flower_placement === undefined ? "balanced" : requiredString(design,"flower_placement",{maxLength:24});
    const heartCount = design.heart_count, roseCount = design.rose_count, roseScale = design.rose_scale;
    if (typeof design.theme !== "string" || !themes.includes(design.theme) ||
        typeof design.palette !== "string" || !palettes.includes(design.palette) ||
        !Array.isArray(design.elements) || design.elements.length > 10 ||
        design.elements.some((item) => typeof item !== "string" || !allowedElements.includes(item)) ||
        new Set(design.elements).size !== design.elements.length ||
        !["balanced","upper-left","upper-right","center"].includes(heartPlacement) ||
        !["balanced","top","bottom","upper-left","upper-right","lower-left","lower-right"].includes(flowerPlacement) ||
        !Number.isInteger(heartCount) || Number(heartCount) < 0 || Number(heartCount) > 8 ||
        !Number.isInteger(roseCount) || Number(roseCount) < 0 || Number(roseCount) > 8 ||
        typeof roseScale !== "number" || !Number.isFinite(roseScale) || roseScale < .65 || roseScale > 1.8) {
      throw new ValidationError("The physical card design is not supported.", [{path:"card_design",message:"Choose a supported theme, palette and decorative layout."}]);
    }
    cardDesign = {theme:design.theme,palette:design.palette,elements:[...design.elements] as string[],heartPlacement,flowerPlacement,heartCount:Number(heartCount),roseCount:Number(roseCount),roseScale};
  }

  return {
    orderType: "card_only",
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
    recipientContactPreference: recipientContactPreference as SurpriseCardOrderInput["recipientContactPreference"],
    recipientContactAuthorised: contactAuthorised,
    preserveSurprise: booleanValue("preserve_surprise", true),
    revealSenderIdentity: booleanValue("reveal_sender_identity", true),
    cardDesignId: optionalUuid(value, "card_design_id"),
    cardDesign,
    printOptionId: optionalUuid(value, "print_option_id"),
    cardMessage: requiredString(value, "card_message", { maxLength: 5000 }),
    cardSenderDisplayName: optionalString(value, "card_sender_display_name", { maxLength: 120 }),
    cardRecipientDisplayName: optionalString(value, "card_recipient_display_name", { maxLength: 120 }),
  };
}
