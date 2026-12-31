/**
 * Rewario — post-payment gift activation orchestration.
 *
 * Called only after the provider-specific atomic funding RPC succeeds.
 * Candidate credentials are transient, HMAC-hashed for verification and
 * AES-GCM encrypted before the database receives them. Plain values are
 * never returned, logged, or written to the database.
 */

import {
  assertGiftCredentialSecrets,
  createGiftCredentialBundle,
  type GiftCredentialSecrets,
} from "./gift-credentials.ts";

interface ActivationOutboxRow {
  id: string;
  status: string;
}

interface ActivationGiftRow {
  id: string;
  gift_reference: string;
  status: string;
}

interface ActivationRpcResult {
  gift_id: string;
  gift_status: string;
  outbox_id: string;
  outbox_status: string;
  replayed: boolean;
}

interface ServiceClient {
  from(table: string): any;
  rpc(
    functionName: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

function readSecret(name: string): string {
  let value = "";
  try {
    value = Deno.env.get(name)?.trim() ?? "";
  } catch {
    value = "";
  }
  if (!value) {
    throw new Error(`${name} is not configured for secure gift activation.`);
  }
  return value;
}

function readSecrets(): GiftCredentialSecrets {
  return {
    hashPepper: readSecret("GIFT_CREDENTIAL_HASH_PEPPER"),
    encryptionKeyBase64: readSecret("GIFT_CREDENTIAL_ENCRYPTION_KEY"),
    encryptionKeyVersion: readSecret("GIFT_CREDENTIAL_ENCRYPTION_KEY_VERSION"),
  };
}

/** Returns readiness only; secret values are never returned or logged. */
export function isGiftActivationConfigurationReady(): boolean {
  try {
    assertGiftCredentialSecrets(readSecrets());
    return true;
  } catch {
    return false;
  }
}

const ACTIVATED_STATUSES = new Set([
  "activated",
  "delivered",
  "scheduled",
  "opened",
  "partially_redeemed",
  "redeemed",
  "expired",
  "refunded",
]);

async function queueRecipientNotifications(
  service: ServiceClient,
  giftId: string,
  giftStatus: string,
): Promise<number> {
  if (giftStatus === "redeemed" || giftStatus === "expired" || giftStatus === "refunded") {
    return 0;
  }

  const result = await service.rpc("queue_gift_recipient_notifications", {
    p_gift_id: giftId,
  });
  if (result.error || !result.data) {
    throw new Error("Recipient gift notifications could not be safely queued.");
  }
  const queued = (result.data as Record<string, unknown>).queued;
  return typeof queued === "number" && Number.isInteger(queued) ? queued : 0;
}

/**
 * Activates a funded gift and queues only an encrypted credential payload.
 * The database RPC serializes concurrent attempts and returns the original
 * outbox row on replay, so retries cannot replace already-issued credentials.
 */
export async function activatePaidGiftCredentials(
  service: ServiceClient,
  giftId: string,
): Promise<{
  giftId: string;
  outboxId: string;
  outboxStatus: string;
  replayed: boolean;
  recipientNotificationsQueued: number;
}> {
  const giftResult = await service.from("digital_gifts")
    .select("id,gift_reference,status")
    .eq("id", giftId)
    .maybeSingle();

  if (giftResult.error || !giftResult.data) {
    throw new Error("The paid gift could not be loaded for secure activation.");
  }

  const gift = giftResult.data as ActivationGiftRow;

  if (gift.status !== "paid") {
    if (!ACTIVATED_STATUSES.has(gift.status)) {
      throw new Error("The gift is not in a state eligible for activation.");
    }
    const existing = await service.from("gift_credential_outbox")
      .select("id,status")
      .eq("gift_id", gift.id)
      .maybeSingle();
    if (existing.error || !existing.data) {
      throw new Error("The existing gift credential delivery record is missing.");
    }
    const outbox = existing.data as ActivationOutboxRow;
    const recipientNotificationsQueued = await queueRecipientNotifications(
      service,
      gift.id,
      gift.status,
    );
    return {
      giftId: gift.id,
      outboxId: outbox.id,
      outboxStatus: outbox.status,
      replayed: true,
      recipientNotificationsQueued,
    };
  }

  const bundle = await createGiftCredentialBundle(
    gift.id,
    gift.gift_reference,
    readSecrets(),
  );

  const activation = await service.rpc("activate_paid_gift_with_credentials", {
    p_gift_id: gift.id,
    p_reveal_pin_hash: bundle.revealPinHash,
    p_redemption_secret_hash: bundle.redemptionSecretHash,
    p_payload_ciphertext: bundle.payloadCiphertext,
    p_payload_nonce: bundle.payloadNonce,
    p_encryption_key_version: bundle.encryptionKeyVersion,
  });

  if (activation.error || !activation.data) {
    throw new Error("The funded gift could not be securely activated.");
  }

  const result = activation.data as ActivationRpcResult;
  if (
    result.gift_id !== gift.id ||
    typeof result.outbox_id !== "string" ||
    typeof result.outbox_status !== "string"
  ) {
    throw new Error("The secure gift activation result is invalid.");
  }

  const recipientNotificationsQueued = await queueRecipientNotifications(
    service,
    gift.id,
    "activated",
  );
  return {
    giftId: result.gift_id,
    outboxId: result.outbox_id,
    outboxStatus: result.outbox_status,
    replayed: result.replayed === true,
    recipientNotificationsQueued,
  };
}
