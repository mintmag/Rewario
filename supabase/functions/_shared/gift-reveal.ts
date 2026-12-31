import { ValidationError } from "./validation.ts";

export interface GiftRevealInput {
  giftReference: string;
  revealPin: string;
}

export function parseGiftRevealInput(value: unknown): GiftRevealInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("A valid gift reveal request is required.");
  }
  const body = value as Record<string, unknown>;
  const allowed = new Set(["gift_reference", "reveal_pin"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValidationError("The gift reveal request contains unsupported fields.");
  }
  const giftReference = typeof body.gift_reference === "string"
    ? body.gift_reference.trim().toUpperCase()
    : "";
  const revealPin = typeof body.reveal_pin === "string"
    ? body.reveal_pin.trim()
    : "";
  if (!/^RW[A-Z0-9]{8,98}$/.test(giftReference)) {
    throw new ValidationError("Enter a valid Rewario gift reference.");
  }
  if (!/^\d{8}$/.test(revealPin)) {
    throw new ValidationError("The reveal PIN must contain exactly eight digits.");
  }
  return { giftReference, revealPin };
}
