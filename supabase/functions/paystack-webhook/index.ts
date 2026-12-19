/**
 * Rewario — Paystack webhook receiver.
 *
 * Public endpoint: cryptographically verifies the exact raw request body,
 * deduplicates provider events, then independently verifies successful
 * transactions with Paystack before invoking atomic gift funding.
 */

import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { activatePaidGiftCredentials } from "../_shared/gift-activation.ts";
import { createPaystackAdapter } from "../_shared/payment-providers/paystack.ts";
import {
  assertPaystackPaymentMatches,
  parsePaystackWebhookEvent,
} from "../_shared/payment-validation.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { jsonResponse } from "../_shared/response.ts";

const MAX_BODY_BYTES = 64 * 1024;

function response(
  requestId: string,
  status: number,
  message: string,
  data: Record<string, unknown> = {},
): Response {
  return jsonResponse({
    success: status < 400,
    message,
    data,
    ...(status >= 400 ? { error: { code: "PAYSTACK_WEBHOOK_FAILED", message } } : {}),
    requestId,
  }, { status, requestId });
}

async function markEventFailed(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  eventId: string,
): Promise<void> {
  const result = await service.from("payment_events")
    .update({ processing_status: "failed" })
    .eq("id", eventId)
    .eq("processing_status", "processing")
    .select("id")
    .maybeSingle();
  if (result.error || !result.data) {
    throw new Error("The payment webhook event failure state could not be confirmed.");
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const rawBuffer = await request.arrayBuffer();
  if (rawBuffer.byteLength === 0 || rawBuffer.byteLength > MAX_BODY_BYTES) {
    return response(context.requestId, 413, "Webhook payload size is invalid.");
  }
  const rawBody = new Uint8Array(rawBuffer);
  const adapter = createPaystackAdapter();

  // Prefer the timestamped signature. If it is present but invalid, do not
  // fall back to the legacy signature header.
  const timestampedSignature = request.headers.get("Paystack-Signature");
  const legacySignature = request.headers.get("x-paystack-signature");
  let signatureValid = false;
  if (timestampedSignature) {
    signatureValid = await adapter.verifyWebhookSignature(rawBody, timestampedSignature);
  } else if (legacySignature) {
    signatureValid = await adapter.verifyLegacyWebhookSignature(rawBody, legacySignature);
  }
  if (!signatureValid) {
    return response(context.requestId, 401, "Webhook signature verification failed.");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return response(context.requestId, 400, "Webhook payload is not valid JSON.");
  }
  let webhookEvent;
  try {
    webhookEvent = parsePaystackWebhookEvent(payload);
  } catch {
    return response(context.requestId, 400, "Webhook transaction identity is invalid.");
  }

  const eventType = webhookEvent.event;
  const reference = webhookEvent.reference;
  const providerTransactionId = webhookEvent.providerTransactionId;

  // This endpoint currently fulfils only successful gift collections.
  // Other Paystack event types are acknowledged but never issue gift value.
  if (eventType !== "charge.success") {
    return response(context.requestId, 200, "Paystack event acknowledged without gift fulfilment.", {
      event: eventType,
      processed: false,
    });
  }

  const service = createSupabaseServiceRoleClient();
  const paymentResult = await service.from("payment_transactions")
    .select("id,user_id,provider_id,amount_minor,currency_code,currency_exponent,status,merchant_reference,provider_reference,payment_purpose,related_entity_type,related_entity_id,customer_email")
    .eq("provider_reference", reference)
    .eq("merchant_reference", reference)
    .eq("payment_purpose", "gift_purchase")
    .eq("related_entity_type", "gift")
    .in("status", ["pending", "processing", "succeeded"])
    .maybeSingle();

  if (paymentResult.error) {
    throw new Error("Unable to locate the Rewario payment for this webhook.");
  }
  if (!paymentResult.data) {
    // Unknown references are not fulfilment instructions. Acknowledge to
    // prevent retries for payments that do not belong to Rewario.
    return response(context.requestId, 200, "Webhook acknowledged; no matching Rewario payment was found.", {
      processed: false,
    });
  }

  const payment = paymentResult.data;
  if (!payment.provider_id || !payment.related_entity_id ||
      payment.currency_code.trim() !== "NGN" ||
      payment.currency_exponent !== 2 ||
      !payment.customer_email) {
    throw new Error("The matched Rewario payment record is incomplete.");
  }

  const providerResult = await service.from("payment_providers")
    .select("provider_code")
    .eq("id", payment.provider_id)
    .maybeSingle();
  if (providerResult.error || providerResult.data?.provider_code !== "paystack") {
    throw new Error("The matched Rewario payment is not assigned to Paystack.");
  }

  const eventKey = `paystack-webhook:${providerTransactionId}`;
  let eventId: string | null = null;
  let eventStatus: string | null = null;

  const insertEvent = await service.from("payment_events").insert({
    transaction_id: payment.id,
    provider_id: payment.provider_id,
    event_type: eventType,
    event_source: "webhook",
    provider_event_id: String(providerTransactionId),
    idempotency_key: eventKey,
    processing_status: "recorded",
    payload_summary: {
      event: eventType,
      reference,
      provider_transaction_id: providerTransactionId,
    },
  }).select("id,processing_status").single();

  if (insertEvent.error) {
    if (insertEvent.error.code !== "23505") {
      throw new Error("The Paystack webhook event could not be recorded.");
    }
    const existing = await service.from("payment_events")
      .select("id,transaction_id,event_type,processing_status")
      .eq("provider_id", payment.provider_id)
      .eq("provider_event_id", String(providerTransactionId))
      .maybeSingle();
    if (existing.error || !existing.data) {
      throw new Error("The existing Paystack webhook event could not be reconciled.");
    }
    if (
      existing.data.transaction_id !== payment.id ||
      existing.data.event_type !== eventType
    ) {
      throw new Error("The Paystack event identifier is already associated with a different payment event.");
    }
    eventId = existing.data.id as string;
    eventStatus = existing.data.processing_status as string;
    if (eventStatus === "processed" || eventStatus === "ignored") {
      return response(context.requestId, 200, "Duplicate Paystack webhook already handled.", {
        duplicate: true,
        processed: eventStatus === "processed",
      });
    }
    if (eventStatus === "processing") {
      return response(context.requestId, 202, "This Paystack webhook is already being processed.", {
        duplicate: true,
        processing: true,
      });
    }
  } else {
    eventId = insertEvent.data.id as string;
    eventStatus = insertEvent.data.processing_status as string;
  }

  if (!eventId) {
    throw new Error("The payment webhook event has no recorded identity.");
  }

  const startStatus = eventStatus === "failed" ? "failed" : "recorded";
  const startUpdate = await service.from("payment_events")
    .update({ processing_status: "processing" })
    .eq("id", eventId)
    .eq("processing_status", startStatus)
    .select("id")
    .maybeSingle();
  if (startUpdate.error || !startUpdate.data) {
    return response(context.requestId, 202, "This Paystack webhook is already being processed.", {
      duplicate: true,
      processing: true,
    });
  }

  try {
    const verified = await adapter.verify(reference);
    try {
      assertPaystackPaymentMatches({
        reference: payment.merchant_reference,
        amountMinor: BigInt(String(payment.amount_minor)),
        currency: "NGN",
        customerEmail: payment.customer_email,
      }, verified);
    } catch {
      await markEventFailed(service, eventId);
      return response(context.requestId, 200, "Webhook details did not match the server-verified payment. No gift value was issued.", {
        processed: false,
      });
    }

    if (verified.id !== providerTransactionId) {
      await markEventFailed(service, eventId);
      return response(context.requestId, 200, "Webhook details did not match the server-verified payment. No gift value was issued.", {
        processed: false,
      });
    }

    if (verified.status !== "success") {
      await markEventFailed(service, eventId);
      return response(context.requestId, 500, "Paystack has not yet confirmed a successful payment. The webhook may be retried.");
    }

    const confirmation = await service.rpc("confirm_paystack_gift_payment", {
      p_payment_transaction_id: payment.id,
      p_verified_reference: verified.reference,
      p_verified_amount_minor: verified.amount,
      p_verified_currency: verified.currency,
      p_verified_customer_email: verified.customerEmail,
      p_provider_transaction_id: String(verified.id),
    });
    if (confirmation.error || !confirmation.data) {
      throw new Error("Atomic gift funding could not be confirmed.");
    }

    const giftActivation = await activatePaidGiftCredentials(
      service,
      payment.related_entity_id,
    );

    const audit = createAuditService(service);
    await audit.record({
      category: "payment",
      action: "webhook_verified",
      outcome: "success",
      actor: { type: "system" },
      resource: {
        type: "payment",
        id: payment.id,
        name: payment.merchant_reference,
      },
      description: "A signed Paystack charge.success webhook was independently verified and gift funding was confirmed atomically.",
      request: {
        requestId: context.requestId,
        correlationId: context.requestId,
        method: request.method,
        path: new URL(request.url).pathname,
      },
      metadata: {
        provider: "paystack",
        provider_transaction_id: String(verified.id),
        gift_id: payment.related_entity_id,
        amount_minor: String(payment.amount_minor),
        currency: "NGN",
        credential_outbox_id: giftActivation.outboxId,
        credential_outbox_status: giftActivation.outboxStatus,
      },
    });

    const finish = await service.from("payment_events")
      .update({
        processing_status: "processed",
        processed_at: new Date().toISOString(),
      })
      .eq("id", eventId)
      .eq("processing_status", "processing")
      .select("id")
      .maybeSingle();
    if (finish.error || !finish.data) {
      throw new Error("The Paystack webhook event could not be marked complete.");
    }

    return response(context.requestId, 200, "Paystack payment verified and Rewario gift funded.", {
      processed: true,
      payment_transaction_id: payment.id,
      gift_id: payment.related_entity_id,
      funding: confirmation.data,
      gift_activation: { status: "activated", credential_delivery: giftActivation.outboxStatus },
    });
  } catch (error) {
    try {
      await markEventFailed(service, eventId);
    } catch {
      // Preserve the original provider/funding failure; a retry can reconcile.
    }
    throw error;
  }
}, {
  functionName: "paystack-webhook",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
