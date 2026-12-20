import { ValidationError } from "./validation.ts";

export interface GiftRedemptionAuthorizationInput {
  giftReference: string;
  redemptionSecret: string;
}

const REDEMPTION_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function parseGiftRedemptionAuthorizationInput(value: unknown): GiftRedemptionAuthorizationInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("A valid gift redemption authorization request is required.");
  }
  const body = value as Record<string, unknown>;
  const allowed = new Set(["gift_reference", "redemption_secret"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValidationError("The gift redemption request contains unsupported fields.");
  }
  const giftReference = typeof body.gift_reference === "string" ? body.gift_reference.trim().toUpperCase() : "";
  const redemptionSecret = typeof body.redemption_secret === "string" ? body.redemption_secret.trim().toUpperCase() : "";
  if (!/^RW[A-Z0-9]{8,98}$/.test(giftReference)) {
    throw new ValidationError("Enter a valid Rewario gift reference.");
  }
  const secretPattern = new RegExp("^[" + REDEMPTION_ALPHABET + "]{20}$");
  if (!secretPattern.test(redemptionSecret)) {
    throw new ValidationError("The redemption secret must contain exactly 20 valid characters.");
  }
  return { giftReference, redemptionSecret };
}
