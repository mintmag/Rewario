import { ValidationError } from "./validation.ts";

export type RecipientThankYouContextType = "digital_gift" | "physical_surprise";

export interface RecipientThankYouPolicy {
  responseWindowDays: number;
  maxTextChars: number;
  allowText: boolean;
  allowVoice: boolean;
  allowVideo: boolean;
}

export interface RecipientThankYouContext {
  contextType: RecipientThankYouContextType;
  contextId: string;
  giftCode: string;
  senderUserId: string;
  recipientDisplayName: string | null;
  responseWindowEndsAt: string;
  isWithinWindow: boolean;
  isEligible: boolean;
  policy: RecipientThankYouPolicy;
}

export function parseRecipientThankYouCode(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("Enter the gift code printed on the card.", [{ path: "gift_code", message: "A valid gift code is required." }]);
  }
  const code = value.trim().toUpperCase();
  if (!/^(RW|RS)[A-F0-9]{30}$/.test(code)) {
    throw new ValidationError("The gift code is not valid.", [{ path: "gift_code", message: "Enter the 32-character Rewario gift code." }]);
  }
  return code;
}

export function calculateThankYouWindowEnd(startValue: string, responseWindowDays: number): string {
  const start = Date.parse(startValue);
  if (!Number.isFinite(start) || !Number.isInteger(responseWindowDays) ||
      responseWindowDays < 1 || responseWindowDays > 90) {
    throw new Error("The recipient thank-you response window is invalid.");
  }
  return new Date(start + responseWindowDays * 24 * 60 * 60 * 1000).toISOString();
}

export function normaliseRecipientThankYouText(value: unknown, maxChars: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new ValidationError("The thank-you message is invalid.", [{ path: "message_text", message: "Enter a short text message." }]);
  }
  const message = value.trim();
  if (!message) return null;
  if (message.length > maxChars) {
    throw new ValidationError("The thank-you message is too long.", [{ path: "message_text", message: `Keep the message within ${maxChars} characters.` }]);
  }
  return message;
}

export async function resolveRecipientThankYouContext(
  service: any,
  value: unknown,
): Promise<RecipientThankYouContext | null> {
  const giftCode = parseRecipientThankYouCode(value);
  const policyResult = await service.from("recipient_thank_you_policies")
    .select("response_window_days,max_text_chars,allow_text,allow_voice,allow_video")
    .eq("id", true)
    .maybeSingle();
  if (policyResult.error || !policyResult.data) throw new Error("Recipient thank-you settings are unavailable.");
  const policy: RecipientThankYouPolicy = {
    responseWindowDays: Number(policyResult.data.response_window_days),
    maxTextChars: Number(policyResult.data.max_text_chars),
    allowText: policyResult.data.allow_text === true,
    allowVoice: policyResult.data.allow_voice === true,
    allowVideo: policyResult.data.allow_video === true,
  };

  if (giftCode.startsWith("RW")) {
    const result = await service.from("digital_gifts")
      .select("id,gift_reference,sender_user_id,recipient_name,opened_at,status")
      .eq("gift_reference", giftCode)
      .maybeSingle();
    if (result.error) throw new Error("The gift reference could not be checked.");
    if (!result.data) return null;
    const startAt = typeof result.data.opened_at === "string" ? result.data.opened_at : null;
    const responseWindowEndsAt = startAt
      ? calculateThankYouWindowEnd(startAt, policy.responseWindowDays)
      : new Date(0).toISOString();
    return {
      contextType: "digital_gift",
      contextId: result.data.id,
      giftCode,
      senderUserId: result.data.sender_user_id,
      recipientDisplayName: typeof result.data.recipient_name === "string" ? result.data.recipient_name : null,
      responseWindowEndsAt,
      isWithinWindow: startAt !== null && Date.now() <= Date.parse(responseWindowEndsAt),
      isEligible: startAt !== null && ["opened", "partially_redeemed", "redeemed"].includes(result.data.status),
      policy,
    };
  }

  const result = await service.from("surprise_orders")
    .select("id,order_reference,sender_user_id,recipient_name,delivered_at,order_status")
    .eq("order_reference", giftCode)
    .maybeSingle();
  if (result.error) throw new Error("The Surprise reference could not be checked.");
  if (!result.data) return null;
  const startAt = typeof result.data.delivered_at === "string" ? result.data.delivered_at : null;
  const responseWindowEndsAt = startAt
    ? calculateThankYouWindowEnd(startAt, policy.responseWindowDays)
    : new Date(0).toISOString();
  return {
    contextType: "physical_surprise",
    contextId: result.data.id,
    giftCode,
    senderUserId: result.data.sender_user_id,
    recipientDisplayName: typeof result.data.recipient_name === "string" ? result.data.recipient_name : null,
    responseWindowEndsAt,
    isWithinWindow: startAt !== null && Date.now() <= Date.parse(responseWindowEndsAt),
    isEligible: startAt !== null && result.data.order_status === "delivered",
    policy,
  };
}
