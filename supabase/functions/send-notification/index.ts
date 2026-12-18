/**
 * Rewario — secure gift credential email dispatcher.
 *
 * This internal worker sends the reveal PIN and redemption secret only to
 * the verified sender email recorded on the successful gift payment. The
 * sender can then share the two credentials with the recipient separately.
 *
 * Raw credentials are decrypted in memory only. They are never written to
 * notification_jobs, logs, audit metadata or other database columns.
 */

import { createEdgeHandler } from "../_shared/edge-handler.ts";
import {
  decryptGiftCredentialPayload,
  type DecryptedGiftCredentialPayload,
  type GiftCredentialSecrets,
} from "../_shared/gift-credentials.ts";
import {
  createResendEmailAdapter,
} from "../_shared/notification-providers/resend.ts";
import {
  NotificationProviderError,
} from "../_shared/notification-providers/types.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";

interface ClaimedOutboxRow {
  id: string;
  gift_id: string;
  payload_ciphertext: string;
  payload_nonce: string;
  encryption_key_version: string;
  idempotency_key: string;
  attempt_count: number;
  claim_token: string;
}

interface GiftDeliveryContext {
  id: string;
  gift_reference: string;
  sender_user_id: string;
  original_value_minor: number;
  currency_code: string;
  currency_exponent: number;
  payment_transaction_id: string;
  status: string;
}

interface PaymentDeliveryContext {
  id: string;
  user_id: string;
  status: string;
  payment_purpose: string;
  related_entity_type: string;
  related_entity_id: string;
  amount_minor: number;
  currency_code: string;
  currency_exponent: number;
  customer_email: string | null;
}

function readSecret(name: string): string {
  let value = "";
  try {
    value = Deno.env.get(name)?.trim() ?? "";
  } catch {
    value = "";
  }
  if (!value) {
    throw new Error(`${name} is not configured.`);
  }
  return value;
}

function jsonResponse(
  value: Record<string, unknown>,
  status = 200,
): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

async function constantTimeSecretMatch(
  supplied: string,
  expected: string,
): Promise<boolean> {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let difference = 0;
  for (let index = 0; index < a.length; index++) {
    difference |= a[index] ^ b[index];
  }
  return difference === 0;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const replacements: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return replacements[character];
  });
}

function isGiftEligibleForCredentialDelivery(status: string): boolean {
  return [
    "activated",
    "delivered",
    "scheduled",
    "opened",
    "partially_redeemed",
    "redeemed",
  ].includes(status);
}

async function completeOutbox(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  row: ClaimedOutboxRow,
  status: "delivered" | "failed" | "expired",
  providerMessageId: string | null,
  errorCode: string | null,
): Promise<void> {
  const result = await service.rpc("complete_gift_credential_outbox", {
    p_outbox_id: row.id,
    p_claim_token: row.claim_token,
    p_delivery_status: status,
    p_provider_message_id: providerMessageId,
    p_error_code: errorCode,
  });
  if (result.error || !result.data) {
    throw new Error("The gift credential delivery state could not be recorded.");
  }
}

async function loadResendRoute(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const provider = await service.from("notification_providers")
    .select("id,is_active,is_test_mode")
    .eq("provider_code", "resend")
    .maybeSingle();

  if (provider.error || !provider.data ||
      provider.data.is_active !== true ||
      provider.data.is_test_mode !== false) {
    throw new Error("The production Resend notification provider is not enabled.");
  }

  const config = await service.from("notification_provider_configs")
    .select("id,secret_reference,sender_identifier,configuration")
    .eq("provider_id", provider.data.id)
    .eq("country_code", "NG")
    .eq("currency_code", "NGN")
    .eq("channel", "email")
    .eq("environment", "production")
    .eq("is_active", true)
    .eq("is_primary", true)
    .maybeSingle();

  if (
    config.error ||
    !config.data ||
    config.data.secret_reference !== "RESEND_API_KEY" ||
    config.data.sender_identifier !== "RESEND_FROM_EMAIL"
  ) {
    throw new Error("The production Resend email route is not configured.");
  }

  return config.data;
}

async function deliverOne(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  row: ClaimedOutboxRow,
  adapter: ReturnType<typeof createResendEmailAdapter>,
  secrets: GiftCredentialSecrets,
): Promise<"delivered" | "retry_queued" | "expired"> {
  const giftResult = await service.from("digital_gifts")
    .select("id,gift_reference,sender_user_id,original_value_minor,currency_code,currency_exponent,payment_transaction_id,status")
    .eq("id", row.gift_id)
    .maybeSingle();

  if (giftResult.error || !giftResult.data) {
    await completeOutbox(service, row, "failed", null, "GIFT_CONTEXT_UNAVAILABLE");
    return "retry_queued";
  }

  const gift = giftResult.data as GiftDeliveryContext;
  if (!isGiftEligibleForCredentialDelivery(gift.status)) {
    await completeOutbox(service, row, "expired", null, "GIFT_NOT_DELIVERABLE");
    return "expired";
  }

  const paymentResult = await service.from("payment_transactions")
    .select("id,user_id,status,payment_purpose,related_entity_type,related_entity_id,amount_minor,currency_code,currency_exponent,customer_email")
    .eq("id", gift.payment_transaction_id)
    .maybeSingle();

  if (paymentResult.error || !paymentResult.data) {
    await completeOutbox(service, row, "failed", null, "GIFT_PAYMENT_CONTEXT_UNAVAILABLE");
    return "retry_queued";
  }

  const payment = paymentResult.data as PaymentDeliveryContext;
  if (
    payment.status !== "succeeded" ||
    payment.payment_purpose !== "gift_purchase" ||
    payment.related_entity_type !== "gift" ||
    payment.related_entity_id !== gift.id ||
    payment.user_id !== gift.sender_user_id ||
    payment.amount_minor !== gift.original_value_minor ||
    payment.currency_code !== gift.currency_code ||
    payment.currency_exponent !== gift.currency_exponent
  ) {
    await completeOutbox(service, row, "expired", null, "GIFT_PAYMENT_MISMATCH");
    return "expired";
  }

  if (!payment.customer_email) {
    await completeOutbox(service, row, "expired", null, "SENDER_EMAIL_MISSING");
    return "expired";
  }

  if (row.encryption_key_version !== secrets.encryptionKeyVersion) {
    await completeOutbox(service, row, "failed", null, "GIFT_ENCRYPTION_KEY_VERSION_UNAVAILABLE");
    return "retry_queued";
  }

  let payload: DecryptedGiftCredentialPayload;
  try {
    payload = await decryptGiftCredentialPayload(
      gift.id,
      row.payload_ciphertext,
      row.payload_nonce,
      secrets,
    );
  } catch {
    await completeOutbox(service, row, "expired", null, "GIFT_CREDENTIAL_PAYLOAD_INVALID");
    return "expired";
  }

  if (payload.gift_reference !== gift.gift_reference) {
    await completeOutbox(service, row, "expired", null, "GIFT_CREDENTIAL_CONTEXT_MISMATCH");
    return "expired";
  }

  const reference = escapeHtml(payload.gift_reference);
  const revealPin = escapeHtml(payload.reveal_pin);
  const redemptionSecret = escapeHtml(payload.redemption_secret);

  const subject = "Your Rewario gift credentials";
  const text = [
    "Your Rewario gift has been funded and activated.",
    "",
    `Gift reference: ${payload.gift_reference}`,
    `Reveal PIN: ${payload.reveal_pin}`,
    `Redemption secret: ${payload.redemption_secret}`,
    "",
    "Share the reveal PIN with the recipient first so they can open the digital envelope.",
    "Share the redemption secret separately when they are ready to redeem the gift value.",
    "Keep both credentials private and do not post them in public chats.",
  ].join("\n");

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#171114;max-width:600px">
      <h2 style="color:#720D25">Your Rewario gift is ready</h2>
      <p>Your payment has been verified and the digital gift is activated.</p>
      <p><strong>Gift reference:</strong> ${reference}</p>
      <p><strong>Reveal PIN:</strong> <code>${revealPin}</code></p>
      <p><strong>Redemption secret:</strong> <code>${redemptionSecret}</code></p>
      <p>Share the reveal PIN first so the recipient can open the digital envelope. Share the redemption secret separately when they are ready to redeem the gift value.</p>
      <p>Keep both credentials private and do not post them in public chats.</p>
      <p>— Rewario</p>
    </div>
  `;

  let providerMessageId: string;
  try {
    const result = await adapter.send({
      to: payment.customer_email,
      subject,
      html,
      text,
      idempotencyKey: row.idempotency_key,
    });
    providerMessageId = result.providerMessageId;
  } catch (error) {
    const providerError = error instanceof NotificationProviderError
      ? error
      : null;
    const errorCode = providerError?.code ?? "NOTIFICATION_DELIVERY_FAILED";
    const retryable = providerError
      ? providerError.retryable || providerError.outcomeUnknown
      : true;
    await completeOutbox(
      service,
      row,
      retryable ? "failed" : "expired",
      null,
      errorCode,
    );
    return retryable ? "retry_queued" : "expired";
  }

  // If the provider accepted the email but this DB write fails, allow the
  // lease to expire. The next worker uses the same Resend idempotency key.
  await completeOutbox(service, row, "delivered", providerMessageId, null);
  return "delivered";
}

const handler = createEdgeHandler(
  async (request) => {
    const expectedSecret = readSecret("REWARIO_NOTIFICATION_WORKER_SECRET");
    if (expectedSecret.length < 32) {
      throw new Error("REWARIO_NOTIFICATION_WORKER_SECRET must contain at least 32 characters.");
    }
    const suppliedSecret = request.headers.get("x-rewario-worker-secret") ?? "";
    if (
      !suppliedSecret ||
      !await constantTimeSecretMatch(suppliedSecret, expectedSecret)
    ) {
      return jsonResponse({ success: false, message: "Worker authentication failed." }, 401);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, message: "A valid JSON request body is required." }, 400);
    }

    if (
      typeof body !== "object" ||
      body === null ||
      Array.isArray(body)
    ) {
      return jsonResponse({ success: false, message: "The worker request is invalid." }, 400);
    }

    const batchSize = (body as Record<string, unknown>).batch_size ?? 5;
    if (typeof batchSize !== "number" || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10) {
      return jsonResponse({ success: false, message: "Batch size must be an integer from 1 to 10." }, 400);
    }

    const service = createSupabaseServiceRoleClient();
    await loadResendRoute(service);

    const apiKey = readSecret("RESEND_API_KEY");
    const fromAddress = readSecret("RESEND_FROM_EMAIL");
    const secrets: GiftCredentialSecrets = {
      hashPepper: readSecret("GIFT_CREDENTIAL_HASH_PEPPER"),
      encryptionKeyBase64: readSecret("GIFT_CREDENTIAL_ENCRYPTION_KEY"),
      encryptionKeyVersion: readSecret("GIFT_CREDENTIAL_ENCRYPTION_KEY_VERSION"),
    };
    const adapter = createResendEmailAdapter({
      apiKey,
      from: fromAddress,
    });

    const claimed = await service.rpc("claim_gift_credential_outbox", {
      p_limit: Number(batchSize),
    });

    if (claimed.error) {
      throw new Error("The gift credential delivery queue could not be claimed.");
    }

    const rows = Array.isArray(claimed.data)
      ? claimed.data as ClaimedOutboxRow[]
      : [];

    let delivered = 0;
    let retryQueued = 0;
    let expired = 0;

    for (const row of rows) {
      const result = await deliverOne(
        service,
        row,
        adapter,
        secrets,
      );
      if (result === "delivered") delivered++;
      else if (result === "retry_queued") retryQueued++;
      else expired++;
    }

    return jsonResponse({
      success: true,
      claimed: rows.length,
      delivered,
      retry_queued: retryQueued,
      expired,
    });
  },
  {
    functionName: "send-notification",
    allowedMethods: ["POST"],
  },
);

Deno.serve(handler);
