/**
 * Rewario — secure digital-gift credential generation and envelope encryption.
 *
 * Reveal PIN and redemption secret are generated independently, stored only
 * as keyed HMAC hashes, and placed in an AES-GCM encrypted delivery payload.
 * Never log or return this bundle to a browser.
 */

const REDEMPTION_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CREDENTIAL_VERSION = 1;

export interface GiftCredentialSecrets {
  hashPepper: string;
  encryptionKeyBase64: string;
  encryptionKeyVersion: string;
}

export interface GiftCredentialBundle {
  revealPinHash: string;
  redemptionSecretHash: string;
  payloadCiphertext: string;
  payloadNonce: string;
  encryptionKeyVersion: string;
  /** Internal transient values. Never log or return to an untrusted client. */
  revealPin: string;
  redemptionSecret: string;
}

export interface DecryptedGiftCredentialPayload {
  version: number;
  gift_id: string;
  gift_reference: string;
  reveal_pin: string;
  redemption_secret: string;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[a-f0-9]{2})+$/i.test(value)) {
    throw new Error("Gift credential nonce is invalid.");
  }
  const bytes = new Uint8Array(new ArrayBuffer(value.length / 2));
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Gift credential encryption key is not valid Base64.");
  }
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function validateSecrets(secrets: GiftCredentialSecrets): Uint8Array<ArrayBuffer> {
  if (new TextEncoder().encode(secrets.hashPepper).length < 32) {
    throw new Error("Gift credential hash pepper must contain at least 32 bytes.");
  }
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(secrets.encryptionKeyVersion)) {
    throw new Error("Gift credential encryption key version is invalid.");
  }
  const key = fromBase64(secrets.encryptionKeyBase64);
  if (key.length !== 32) {
    throw new Error("Gift credential encryption key must be exactly 32 bytes.");
  }
  return key;
}

/** Validate all long-lived credential secrets without generating or persisting credentials. */
export function assertGiftCredentialSecrets(secrets: GiftCredentialSecrets): void {
  const key = validateSecrets(secrets);
  key.fill(0);
}

function generateRevealPin(): string {
  const range = 100_000_000;
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % range);
  const sample = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(sample);
    if (sample[0] < limit) {
      return String(sample[0] % range).padStart(8, "0");
    }
  }
}

function generateRedemptionSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, (byte) => REDEMPTION_ALPHABET[byte & 31]).join("");
}

export async function hashGiftCredential(
  giftId: string,
  purpose: "reveal" | "redemption" | "collection",
  value: string,
  pepper: string,
): Promise<string> {
  if (new TextEncoder().encode(pepper).length < 32) {
    throw new Error("Gift credential hash pepper must contain at least 32 bytes.");
  }
  if (!/^[0-9a-f-]{36}$/i.test(giftId) || !value || value.length > 128) {
    throw new Error("Gift credential verification input is invalid.");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const message = new TextEncoder().encode(
    `rewario:gift-credential:v${CREDENTIAL_VERSION}:${purpose}:${giftId}:${value}`,
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  return toHex(digest);
}

function additionalData(giftId: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    `rewario:gift-credential-outbox:v${CREDENTIAL_VERSION}:${giftId}`,
  );
}

export async function createGiftCredentialBundle(
  giftId: string,
  giftReference: string,
  secrets: GiftCredentialSecrets,
): Promise<GiftCredentialBundle> {
  if (!/^[0-9a-f-]{36}$/i.test(giftId) || !/^RW[A-Z0-9]{8,98}$/.test(giftReference)) {
    throw new Error("Gift identity is invalid for credential activation.");
  }
  const encryptionKeyBytes = validateSecrets(secrets);
  const revealPin = generateRevealPin();
  const redemptionSecret = generateRedemptionSecret();

  const [revealPinHash, redemptionSecretHash] = await Promise.all([
    hashGiftCredential(giftId, "reveal", revealPin, secrets.hashPepper),
    hashGiftCredential(giftId, "redemption", redemptionSecret, secrets.hashPepper),
  ]);

  const key = await crypto.subtle.importKey(
    "raw",
    encryptionKeyBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const payload: DecryptedGiftCredentialPayload = {
    version: CREDENTIAL_VERSION,
    gift_id: giftId,
    gift_reference: giftReference,
    reveal_pin: revealPin,
    redemption_secret: redemptionSecret,
  };
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: additionalData(giftId),
      tagLength: 128,
    },
    key,
    plaintext,
  ));

  return {
    revealPinHash,
    redemptionSecretHash,
    payloadCiphertext: toBase64(ciphertext),
    payloadNonce: toHex(nonce),
    encryptionKeyVersion: secrets.encryptionKeyVersion,
    revealPin,
    redemptionSecret,
  };
}

export async function decryptGiftCredentialPayload(
  giftId: string,
  ciphertextBase64: string,
  nonceHex: string,
  secrets: GiftCredentialSecrets,
): Promise<DecryptedGiftCredentialPayload> {
  const encryptionKeyBytes = validateSecrets(secrets);
  const key = await crypto.subtle.importKey(
    "raw",
    encryptionKeyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromHex(nonceHex),
      additionalData: additionalData(giftId),
      tagLength: 128,
    },
    key,
    fromBase64(ciphertextBase64),
  );

  const value: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
    throw new Error("Decrypted gift credential payload is invalid.");
  }
  const payload = value as Record<string, unknown>;
  if (
    payload.version !== CREDENTIAL_VERSION ||
    payload.gift_id !== giftId ||
    typeof payload.gift_reference !== "string" ||
    typeof payload.reveal_pin !== "string" ||
    !/^\d{8}$/.test(payload.reveal_pin) ||
    typeof payload.redemption_secret !== "string" ||
    !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$/.test(payload.redemption_secret)
  ) {
    throw new Error("Decrypted gift credential payload failed validation.");
  }
  return payload as unknown as DecryptedGiftCredentialPayload;
}


/** Hash a merchant collection code against both its gift and its individual order. */
export async function hashMerchantGiftCollectionPass(
  giftId: string,
  merchantOrderId: string,
  value: string,
  pepper: string,
): Promise<string> {
  if (new TextEncoder().encode(pepper).length < 32) {
    throw new Error("Gift credential hash pepper must contain at least 32 bytes.");
  }
  if (!/^[0-9a-f-]{36}$/i.test(giftId) ||
      !/^[0-9a-f-]{36}$/i.test(merchantOrderId) ||
      !/^\\d{8}$/.test(value)) {
    throw new Error("Merchant collection pass verification input is invalid.");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const message = new TextEncoder().encode(
    `rewario:merchant-credits-collection:v1:${giftId}:${merchantOrderId}:${value}`,
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  return toHex(digest);
}
