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
  designId: string;
  giftChoiceMode: "free_choice" | "restricted";
  restrictedRedemptionType?: "merchant_product" | "partner_service" | "value_service";
  restrictedRedemptionId?: string;
  senderMessage: string;
  recipientName?: string;
  recipientCountryCode: string;
  recipientState: string;
  recipientCity?: string;
  recipientLocationAcknowledged: boolean;
  recipientEmail?: string;
  recipientWhatsappPhone: string;
  recipientSmsPhone: string;
  recipientNotificationConsent: boolean;
  senderDisplayMode: "named" | "anonymous" | "company";
  senderDisplayName?: string;
  companyName?: string;
  companyLogoUrl?: string;
  scheduledDeliveryAt?: string;
}

const ALLOWED_KEYS = [
  "amount",
  "design_id",
  "gift_choice_mode",
  "restricted_redemption_type",
  "restricted_redemption_id",
  "sender_message",
  "recipient_name",
  "recipient_country_code",
  "recipient_state",
  "recipient_city",
  "recipient_location_acknowledged",
  "recipient_email",
  "recipient_whatsapp_phone",
  "recipient_sms_phone",
  "recipient_notification_consent",
  "sender_display_mode",
  "sender_display_name",
  "company_name",
  "company_logo_url",
  "scheduled_delivery_at",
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

  const designId = optionalUuid(value, "design_id");
  if (!designId) {
    throw new ValidationError("Choose a published Rewario card design.", [
      { path: "design_id", message: "A card design is required." },
    ]);
  }

  const giftChoiceMode = optionalString(value, "gift_choice_mode", { maxLength: 20 }) ?? "free_choice";
  if (giftChoiceMode !== "free_choice" && giftChoiceMode !== "restricted") {
    throw new ValidationError("Choose a valid digital gift choice mode.");
  }
  const restrictedRedemptionType = optionalString(value, "restricted_redemption_type", { maxLength: 30 });
  const restrictedRedemptionId = optionalUuid(value, "restricted_redemption_id");
  if (giftChoiceMode === "restricted") {
    if (!restrictedRedemptionType || !["merchant_product","partner_service","value_service"].includes(restrictedRedemptionType) || !restrictedRedemptionId) {
      throw new ValidationError("Choose a valid restricted merchant, partner or value-service selection.");
    }
  } else if (restrictedRedemptionType !== undefined || restrictedRedemptionId !== undefined) {
    throw new ValidationError("Free-choice gifts cannot contain a restricted redemption selection.");
  }

  const senderMessageValue = requiredString(value, "sender_message", {
    minLength: 2,
    maxLength: 10000,
  });
  const senderMessage = senderMessageValue.trim();
  if (senderMessage.length < 2) {
    throw new ValidationError("A personal gift message is required.", [
      { path: "sender_message", message: "Write at least two characters for the recipient." },
    ]);
  }

  const recipientCountryCode = optionalString(value, "recipient_country_code", { maxLength: 2 })?.toUpperCase() ?? "NG";
  if (!/^[A-Z]{2}$/.test(recipientCountryCode) || recipientCountryCode !== "NG") {
    throw new ValidationError("Digital redemption is currently available only in supported Nigerian locations.");
  }
  const recipientState = requiredString(value, "recipient_state", { minLength: 2, maxLength: 100 });
  const recipientCity = optionalString(value, "recipient_city", { minLength: 2, maxLength: 100 });
  const locationAcknowledgement = value.recipient_location_acknowledged;
  if (locationAcknowledgement !== undefined && typeof locationAcknowledgement !== "boolean") {
    throw new ValidationError("Recipient location acknowledgement must be confirmed explicitly.");
  }
  const recipientLocationAcknowledged = locationAcknowledgement === true;

  const recipientEmail = optionalEmail(value, "recipient_email");
  const recipientWhatsappPhone = optionalPhoneNumber(value, "recipient_whatsapp_phone");
  const recipientSmsPhone = optionalPhoneNumber(value, "recipient_sms_phone");
  if (!recipientWhatsappPhone) {
    throw new ValidationError("The recipient WhatsApp number is required.", [
      { path: "recipient_whatsapp_phone", message: "Provide a valid international WhatsApp number." },
    ]);
  }
  if (!recipientSmsPhone) {
    throw new ValidationError("The recipient phone number is required.", [
      { path: "recipient_sms_phone", message: "Provide a valid international phone number." },
    ]);
  }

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
  const hasRecipientContact = Boolean(
    recipientEmail || recipientWhatsappPhone || recipientSmsPhone
  );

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

  return {
    amount,
    amountDecimal: moneyToDecimal(amount),
    designId,
    giftChoiceMode,
    restrictedRedemptionType: restrictedRedemptionType as GiftDraftInput["restrictedRedemptionType"],
    restrictedRedemptionId,
    senderMessage,
    recipientName: optionalString(value, "recipient_name", { maxLength: 120 }),
    recipientCountryCode,
    recipientState,
    recipientCity,
    recipientLocationAcknowledged,
    recipientEmail,
    recipientWhatsappPhone,
    recipientSmsPhone,
    recipientNotificationConsent,
    senderDisplayMode: displayModeValue,
    senderDisplayName,
    companyName,
    companyLogoUrl,
    scheduledDeliveryAt,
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
