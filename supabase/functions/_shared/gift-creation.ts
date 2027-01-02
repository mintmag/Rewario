/**
 * Rewario — Gift draft creation contract.
 *
 * This module validates customer-supplied gift details only.
 * It does not issue gift value, debit Rewario Credit, confirm payment,
 * send notifications, or activate a gift.
 */

import {
  isPositiveMoney,
  moneyToDecimal,
  parseMoney,
  type Money,
} from "./money.ts";
import {
  assertAllowedKeys,
  assertObject,
  optionalEmail,
  optionalPhoneNumber,
  optionalString,
  optionalUuid,
  requiredString,
  type JsonObject,
  ValidationError,
} from "./validation.ts";

const MAX_BIGINT = 9_223_372_036_854_775_807n;

export interface GiftDraftInput {
  amount: Money;
  amountDecimal: string;
  senderMessage: string;
  cardDedication?: string;
  recipientName?: string;
  recipientEmail?: string;
  recipientWhatsappPhone?: string;
  recipientSmsPhone?: string;
  recipientNotificationConsent: boolean;
  senderDisplayMode: "named" | "anonymous" | "company";
  senderDisplayName?: string;
  companyName?: string;
  companyLogoUrl?: string;
  scheduledDeliveryAt?: string;
  cardDesign?: { theme: string; palette: string; elements: string[]; heartPlacement: string; flowerPlacement?: string; heartCount: number; roseCount: number; roseScale: number };
  designId?: string;
}

const ALLOWED_KEYS = [
  "amount",
  "sender_message",
  "card_dedication",
  "recipient_name",
  "recipient_email",
  "recipient_whatsapp_phone",
  "recipient_sms_phone",
  "recipient_notification_consent",
  "sender_display_mode",
  "sender_display_name",
  "company_name",
  "company_logo_url",
  "scheduled_delivery_at",
  "card_design",
  "design_id",
] as const;

function optionalHttpsUrl(
  object: JsonObject,
  key: string,
): string | undefined {
  const value = optionalString(object, key, { maxLength: 2048 });
  if (value === undefined) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ValidationError("Invalid company logo URL.", [
      { path: key, message: "Enter a valid HTTPS URL." },
    ]);
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    throw new ValidationError("Invalid company logo URL.", [
      { path: key, message: "Company logo URLs must use HTTPS." },
    ]);
  }

  return parsed.toString();
}

function optionalFutureDate(
  object: JsonObject,
  key: string,
  nowMs: number,
): string | undefined {
  const value = optionalString(object, key, { maxLength: 64 });
  if (value === undefined) return undefined;

  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new ValidationError("Invalid scheduled delivery time.", [
      { path: key, message: "Include an explicit timezone or Z suffix." },
    ]);
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || timestamp <= nowMs) {
    throw new ValidationError("Invalid scheduled delivery time.", [
      { path: key, message: "Scheduled delivery must be a valid future time." },
    ]);
  }

  return new Date(timestamp).toISOString();
}

/**
 * Parse and normalise a Nigeria-first Rewario Gifts draft request.
 * The client cannot choose the country, currency, sender ID, payment
 * transaction, gift status, or financial balance.
 */
export function parseGiftDraftInput(
  value: unknown,
  nowMs = Date.now(),
): GiftDraftInput {
  assertObject(value);
  assertAllowedKeys(value, ALLOWED_KEYS);

  const amountText = requiredString(value, "amount", {
    minLength: 1,
    maxLength: 30,
  });
  const amount = parseMoney(amountText, "NGN");

  if (!isPositiveMoney(amount) || amount.amountMinor > MAX_BIGINT) {
    throw new ValidationError("Gift amount is outside the permitted range.", [
      { path: "amount", message: "Enter a positive NGN amount." },
    ]);
  }

  const senderMessageValue = requiredString(value, "sender_message", {
    minLength: 1,
    maxLength: 10000,
  });
  const senderMessage = senderMessageValue.trim();
  const cardDedication = optionalString(value, "card_dedication", { maxLength: 500 });
  if (!senderMessage) throw new ValidationError("A personal gift message is required.", [
    { path: "sender_message", message: "Write a message for the recipient." },
  ]);

  const recipientEmail = optionalEmail(value, "recipient_email");
  const recipientWhatsappPhone = optionalPhoneNumber(value, "recipient_whatsapp_phone");
  const recipientSmsPhone = optionalPhoneNumber(value, "recipient_sms_phone");
  if (!recipientWhatsappPhone || !recipientSmsPhone) throw new ValidationError("Both recipient phone destinations are required.", [
    { path: !recipientWhatsappPhone ? "recipient_whatsapp_phone" : "recipient_sms_phone", message: "Provide both WhatsApp and SMS phone numbers in international format." },
  ]);

  const displayModeValue = optionalString(value, "sender_display_mode", {
    maxLength: 16,
  }) ?? "named";

  if (
    displayModeValue !== "named" &&
    displayModeValue !== "anonymous" &&
    displayModeValue !== "company"
  ) {
    throw new ValidationError("Invalid sender display mode.", [
      { path: "sender_display_mode", message: "Choose named, anonymous, or company." },
    ]);
  }

  const senderDisplayName = optionalString(value, "sender_display_name", {
    maxLength: 120,
  });
  const companyName = optionalString(value, "company_name", {
    maxLength: 160,
  });
  const companyLogoUrl = optionalHttpsUrl(value, "company_logo_url");

  if (displayModeValue === "company" && !companyName) {
    throw new ValidationError("Company branding details are incomplete.", [
      { path: "company_name", message: "A company name is required for company display mode." },
    ]);
  }

  if (
    displayModeValue !== "company" &&
    (companyName !== undefined || companyLogoUrl !== undefined)
  ) {
    throw new ValidationError("Company branding is only available in company display mode.", [
      { path: "sender_display_mode", message: "Choose company display mode to use company branding." },
    ]);
  }

  if (displayModeValue === "anonymous" && senderDisplayName !== undefined) {
    throw new ValidationError("Anonymous gifts cannot include a sender display name.", [
      { path: "sender_display_name", message: "Remove the sender name for anonymous gifts." },
    ]);
  }

  const notificationConsentValue = value.recipient_notification_consent;
  if (
    notificationConsentValue !== undefined &&
    typeof notificationConsentValue !== "boolean"
  ) {
    throw new ValidationError("Recipient notification consent must be confirmed explicitly.", [
      {
        path: "recipient_notification_consent",
        message: "Use true only when the recipient has agreed to receive this gift notification.",
      },
    ]);
  }

  const recipientNotificationConsent = notificationConsentValue === true;
  const hasRecipientContact = Boolean(recipientEmail || recipientWhatsappPhone || recipientSmsPhone);

  if (recipientNotificationConsent && !hasRecipientContact) {
    throw new ValidationError("Recipient notification consent requires a contact destination.", [
      {
        path: "recipient_notification_consent",
        message: "Provide at least one recipient contact channel.",
      },
    ]);
  }

  const scheduledDeliveryAt = optionalFutureDate(
    value,
    "scheduled_delivery_at",
    nowMs,
  );

  const designId = optionalUuid(value, "design_id");
  if (designId && value.card_design !== undefined && value.card_design !== null) {
    throw new ValidationError("Choose one saved Rewario design or one custom Card Studio design, not both.");
  }
  let cardDesign: GiftDraftInput["cardDesign"];
  if (value.card_design !== undefined && value.card_design !== null) {
    const design = value.card_design as JsonObject;
    assertObject(design);
    assertAllowedKeys(design, ["theme", "palette", "elements", "heart_placement", "flower_placement", "heart_count", "rose_count", "rose_scale"]);
    const theme = requiredString(design, "theme", { minLength: 1, maxLength: 24 });
    const palette = requiredString(design, "palette", { minLength: 1, maxLength: 24 });
    const themes = ["romantic", "birthday", "corporate", "celebration", "minimal", "elegant"];
    const palettes = ["champagne", "burgundy", "emerald", "blush", "ivory", "midnight", "crimson", "lavender", "ocean", "onyx", "sage"];
    const elementsAllowed = ["rose", "tulip", "sunflower", "lily", "heart", "ribbon", "petals", "stars", "confetti", "leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"];
    const elements = design.elements;
    const heartPlacement = requiredString(design, "heart_placement", { minLength: 1, maxLength: 24 });
    const flowerPlacement = design.flower_placement === undefined ? "balanced" : requiredString(design, "flower_placement", { minLength: 1, maxLength: 24 });
    const heartCount = design.heart_count;
    const roseCount = design.rose_count;
    const roseScale = design.rose_scale;
    if (!themes.includes(theme) || !palettes.includes(palette) ||
        !Array.isArray(elements) || elements.length > elementsAllowed.length ||
        elements.some((item) => typeof item !== "string" || !elementsAllowed.includes(item)) ||
        new Set(elements).size !== elements.length ||
        !["balanced", "upper-left", "upper-right", "center"].includes(heartPlacement) ||
        !["balanced", "top", "bottom", "upper-left", "upper-right", "lower-left", "lower-right"].includes(flowerPlacement) ||
        typeof heartCount !== "number" || !Number.isInteger(heartCount) || heartCount < 0 || heartCount > 8 ||
        typeof roseCount !== "number" || !Number.isInteger(roseCount) || roseCount < 0 || roseCount > 8 ||
        typeof roseScale !== "number" || !Number.isFinite(roseScale) || roseScale < 0.65 || roseScale > 1.8) {
      throw new ValidationError("The card design is not supported.", [
        { path: "card_design", message: "Choose a supported theme, colour palette and decorative layout." },
      ]);
    }
    cardDesign = { theme, palette, elements: [...elements] as string[], heartPlacement, flowerPlacement, heartCount, roseCount, roseScale };
  }
  if (!designId && !cardDesign) {
    throw new ValidationError("Choose a Rewario card design or create a custom design in Card Studio before saving the gift.");
  }

  return {
    amount,
    amountDecimal: moneyToDecimal(amount),
    senderMessage,
    cardDedication,
    recipientName: optionalString(value, "recipient_name", { maxLength: 120 }),
    recipientEmail,
    recipientWhatsappPhone,
    recipientSmsPhone,
    recipientNotificationConsent,
    senderDisplayMode: displayModeValue,
    senderDisplayName,
    companyName,
    companyLogoUrl,
    scheduledDeliveryAt,
    cardDesign,
    designId,
  };
}

/**
 * A stable, high-entropy public reference derived from the already-hashed
 * idempotency key. Repeated requests with the same key resolve to one gift.
 */
export function createGiftReference(keyHash: string): string {
  if (!/^[a-f0-9]{64}$/i.test(keyHash)) {
    throw new Error("A valid idempotency key hash is required.");
  }

  return `RW${keyHash.slice(0, 30).toUpperCase()}`;
}

/**
 * Creates an unissued, one-way credential hash for a draft record.
 * The raw random value is discarded and never returned or logged.
 * Activation must replace these hashes with recipient-delivery credentials.
 */
export async function createUnissuedCredentialHash(): Promise<string> {
  const randomValue = crypto.getRandomValues(new Uint8Array(32));
  const digest = await crypto.subtle.digest("SHA-256", randomValue);

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
