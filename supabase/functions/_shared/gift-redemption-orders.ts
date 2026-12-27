import { ValidationError } from "./validation.ts";

export interface GiftRedemptionSessionInput {
  giftReference: string;
  accessToken: string;
}

export interface GiftRedemptionOrderInput extends GiftRedemptionSessionInput {
  optionCode: string;
  amountMinor: string;
  idempotencyKey: string;
  details: Record<string, string>;
}

function readGiftReference(value: unknown): string {
  const reference = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!/^RW[A-Z0-9]{8,98}$/.test(reference)) {
    throw new ValidationError("Enter a valid Rewario gift reference.");
  }
  return reference;
}

function readAccessToken(value: unknown): string {
  const token = typeof value === "string" ? value.trim() : "";
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
    throw new ValidationError("A valid redemption authorization session is required.");
  }
  return token;
}

export function parseGiftRedemptionSessionInput(value: unknown): GiftRedemptionSessionInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("A valid redemption session request is required.");
  }
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !["gift_reference", "access_token"].includes(key))) {
    throw new ValidationError("The redemption session request contains unsupported fields.");
  }
  return {
    giftReference: readGiftReference(body.gift_reference),
    accessToken: readAccessToken(body.access_token),
  };
}

export function parseGiftRedemptionOrderInput(value: unknown): GiftRedemptionOrderInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("A valid gift redemption order request is required.");
  }
  const body = value as Record<string, unknown>;
  const allowed = new Set([
    "gift_reference", "access_token", "option_code",
    "amount_minor", "idempotency_key", "details",
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValidationError("The redemption order request contains unsupported fields.");
  }

  const optionCode = typeof body.option_code === "string" ? body.option_code.trim() : "";
  if (!/^[a-z0-9_]{3,80}$/.test(optionCode)) {
    throw new ValidationError("Choose a valid redemption option.");
  }

  const amountMinor = typeof body.amount_minor === "string" ? body.amount_minor.trim() : "";
  if (!/^[1-9][0-9]{0,18}$/.test(amountMinor) ||
      BigInt(amountMinor) > 9223372036854775807n) {
    throw new ValidationError("Enter a valid redemption amount in minor currency units.");
  }

  const idempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
  if (!/^[A-Za-z0-9:_-]{16,200}$/.test(idempotencyKey)) {
    throw new ValidationError("The redemption request identifier is invalid.");
  }

  if (!body.details || typeof body.details !== "object" || Array.isArray(body.details)) {
    throw new ValidationError("Redemption details must be an object.");
  }
  const rawDetails = body.details as Record<string, unknown>;
  const allowedDetails = new Set(["phone_number", "network", "offer_reference", "service_type", "provider_code", "customer_reference", "account_type"]);
  if (Object.keys(rawDetails).some((key) => !allowedDetails.has(key))) {
    throw new ValidationError("The redemption details contain unsupported fields.");
  }

  const details: Record<string, string> = {};
  if (rawDetails.phone_number !== undefined) {
    if (typeof rawDetails.phone_number !== "string" || !/^\+[1-9][0-9]{7,14}$/.test(rawDetails.phone_number.trim())) {
      throw new ValidationError("Enter a valid recipient phone number in international format.");
    }
    details.phone_number = rawDetails.phone_number.trim();
  }
  if (rawDetails.network !== undefined) {
    if (typeof rawDetails.network !== "string" || !["mtn","glo","airtel","9mobile"].includes(rawDetails.network.trim().toLowerCase())) {
      throw new ValidationError("Choose a supported mobile network.");
    }
    details.network = rawDetails.network.trim().toLowerCase();
  }
  if (rawDetails.offer_reference !== undefined) {
    if (typeof rawDetails.offer_reference !== "string" ||
        !/^[A-Za-z0-9_-]{2,100}$/.test(rawDetails.offer_reference.trim())) {
      throw new ValidationError("Enter a valid redemption offer reference.");
    }
    details.offer_reference = rawDetails.offer_reference.trim();
  }
  if (rawDetails.service_type !== undefined) {
    if (typeof rawDetails.service_type !== "string" || !["electricity","television","internet"].includes(rawDetails.service_type.trim())) {
      throw new ValidationError("Choose a supported utility service type.");
    }
    details.service_type = rawDetails.service_type.trim();
  }
  if (rawDetails.provider_code !== undefined) {
    if (typeof rawDetails.provider_code !== "string" || !/^[A-Za-z0-9_-]{2,80}$/.test(rawDetails.provider_code.trim())) {
      throw new ValidationError("Choose a valid utility provider.");
    }
    details.provider_code = rawDetails.provider_code.trim();
  }
  if (rawDetails.customer_reference !== undefined) {
    if (typeof rawDetails.customer_reference !== "string" || !/^[A-Za-z0-9_-]{4,80}$/.test(rawDetails.customer_reference.trim())) {
      throw new ValidationError("Enter a valid meter, smartcard or utility account number.");
    }
    details.customer_reference = rawDetails.customer_reference.trim();
  }
  if (rawDetails.account_type !== undefined) {
    if (typeof rawDetails.account_type !== "string" || !["prepaid","postpaid"].includes(rawDetails.account_type.trim())) {
      throw new ValidationError("Choose a supported utility account type.");
    }
    details.account_type = rawDetails.account_type.trim();
  }

  return {
    giftReference: readGiftReference(body.gift_reference),
    accessToken: readAccessToken(body.access_token),
    optionCode,
    amountMinor,
    idempotencyKey,
    details,
  };
}
