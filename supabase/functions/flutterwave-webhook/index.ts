/**
 * Rewario — Flutterwave webhook receiver.
 *
 * Accepts Flutterwave legacy v3 and current v4 event envelopes, verifies
 * the exact raw-body signature (or legacy verif-hash), deduplicates events,
 * and independently verifies the payment by its immutable Rewario reference.
 * Webhook payload amounts and statuses are never used to issue value.
 */

import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { recordSecuritySignal } from "../_shared/security-telemetry.ts";
import { activatePaidGiftCredentials } from "../_shared/gift-activation.ts";
import { createFlutterwaveAdapter } from "../_shared/payment-providers/flutterwave.ts";
import {
  assertFlutterwavePaymentMatches,
  parseFlutterwaveWebhookEvent,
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
    ...(status >= 400 ? { error: { code: "FLUTTERWAVE_WEBHOOK_FAILED", message } } : {}),
    requestId,
  }, { status, requestId });
}

async function markEventFailed(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  eventId: string,
  claimToken: string,
): Promise<void> {
  const result = await service.rpc("fail_payment_event", {
    p_event_id: eventId,
    p_claim_token: claimToken,
  });
  if (result.error || result.data !== true) {
    throw new Error("The payment webhook event failure state could not be confirmed for the current claim.");
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const rawBuffer = await request.arrayBuffer();
  if (rawBuffer.byteLength === 0 || rawBuffer.byteLength > MAX_BODY_BYTES) {
    return response(context.requestId, 413, "Webhook payload size is invalid.");
  }
  const rawBody = new Uint8Array(rawBuffer);
  const adapter = createFlutterwaveAdapter();

  // Prefer the current HMAC signature. A present but invalid HMAC must not
  // fall back to the legacy shared-secret header.
  const signature = request.headers.get("flutterwave-signature");
  const legacyHash = request.headers.get("verif-hash");
  let signatureValid = false;
  if (signature) {
    signatureValid = await adapter.verifyWebhookSignature(rawBody, signature);
  } else if (legacyHash) {
    signatureValid = adapter.verifyLegacyWebhookSecretHash(legacyHash);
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
    webhookEvent = parseFlutterwaveWebhookEvent(payload);
  } catch {
    return response(context.requestId, 400, "Webhook transaction identity is invalid.");
  }

  const eventType = webhookEvent.event;
  if (eventType !== "charge.completed" && eventType !== "charge.failed") {
    return response(context.requestId, 200, "Flutterwave event acknowledged without gift fulfilment.", {
      event: eventType,
      processed: false,
    });
  }

  const service = createSupabaseServiceRoleClient();
  const paymentResult = await service.from("payment_transactions")
    .select("id,user_id,provider_id,amount_minor,currency_code,currency_exponent,status,merchant_reference,provider_reference,payment_purpose,related_entity_type,related_entity_id,customer_email")
    .eq("provider_reference", webhookEvent.reference)
    .eq("merchant_reference", webhookEvent.reference)
    .in("status", ["pending", "processing", "succeeded", "failed"])
    .maybeSingle();

  if (paymentResult.error) {
    throw new Error("Unable to locate the Rewario payment for this webhook.");
  }
  if (!paymentResult.data) {
    await recordSecuritySignal(service, request, context.requestId, {
      eventType: "fraud_signal",
      severity: "high",
      riskScore: 90,
      provider: "flutterwave",
      reason: "signed_success_webhook_without_matching_rewario_payment",
      providerTransactionId: webhookEvent.providerTransactionId,
      reference: webhookEvent.reference,
    });
    return response(context.requestId, 200, "Webhook acknowledged; no matching Rewario payment was found.", {
      processed: false,
    });
  }

  const payment = paymentResult.data;
  if (!["gift_purchase","redemption_top_up"].includes(payment.payment_purpose) ||
      (payment.payment_purpose === "gift_purchase" && payment.related_entity_type !== "gift") ||
      (payment.payment_purpose === "redemption_top_up" && payment.related_entity_type !== "gift_redemption_top_up")) {
    return response(context.requestId, 200, "Webhook acknowledged; this payment purpose is not eligible for this provider settlement path.", { processed: false });
  }
  if (
    !payment.provider_id ||
    !payment.related_entity_id ||
    payment.currency_code.trim() !== "NGN" ||
    payment.currency_exponent !== 2 ||
    !payment.customer_email
  ) {
    throw new Error("The matched Rewario payment record is incomplete.");
  }

  const providerResult = await service.from("payment_providers")
    .select("provider_code")
    .eq("id", payment.provider_id)
    .maybeSingle();
  if (providerResult.error || providerResult.data?.provider_code !== "flutterwave") {
    throw new Error("The matched Rewario payment is not assigned to Flutterwave.");
  }

  const checkoutState = await service.rpc("is_payment_checkout_initialized", {
    p_payment_id: payment.id,
    p_provider_code: "flutterwave",
    p_provider_reference: webhookEvent.reference,
  });
  if (checkoutState.error) throw new Error("The Rewario checkout authorization could not be verified.");
  if (checkoutState.data !== true) {
    await recordSecuritySignal(service, request, context.requestId, {
      eventType: "fraud_signal",
      severity: "critical",
      riskScore: 99,
      provider: "flutterwave",
      reason: "provider_payment_without_platform_initialized_checkout",
      providerTransactionId: webhookEvent.providerTransactionId,
      reference: webhookEvent.reference,
      affectedUserId: payment.user_id,
    });
    return response(context.requestId, 200, "Payment event acknowledged for security review. No gift value was issued.", { processed: false });
  }

  const eventKey = `flutterwave-webhook:${webhookEvent.webhookEventId}`;
  let eventId: string | null = null;
  let eventStatus: string | null = null;

  const insertEvent = await service.from("payment_events").insert({
    transaction_id: payment.id,
    provider_id: payment.provider_id,
    event_type: eventType,
    event_source: "webhook",
    provider_event_id: webhookEvent.webhookEventId,
    idempotency_key: eventKey,
    processing_status: "recorded",
    payload_summary: {
      event: eventType,
      reference: webhookEvent.reference,
      provider_transaction_id: webhookEvent.providerTransactionId,
      webhook_event_id: webhookEvent.webhookEventId,
    },
  }).select("id,processing_status").single();

  if (insertEvent.error) {
    if (insertEvent.error.code !== "23505") {
      throw new Error("The Flutterwave webhook event could not be recorded.");
    }
    const existing = await service.from("payment_events")
      .select("id,transaction_id,event_type,processing_status")
      .eq("provider_id", payment.provider_id)
      .eq("provider_event_id", webhookEvent.webhookEventId)
      .maybeSingle();
    if (existing.error || !existing.data) {
      throw new Error("The existing Flutterwave webhook event could not be reconciled.");
    }
    if (
      existing.data.transaction_id !== payment.id ||
      existing.data.event_type !== eventType
    ) {
      throw new Error("The Flutterwave event identifier is already associated with a different payment event.");
    }
    eventId = existing.data.id as string;
    eventStatus = existing.data.processing_status as string;
    if (eventStatus === "processed" || eventStatus === "ignored") {
      return response(context.requestId, 200, "Duplicate Flutterwave webhook already handled.", {
        duplicate: true,
        processed: eventStatus === "processed",
      });
    }
  } else {
    eventId = insertEvent.data.id as string;
    eventStatus = insertEvent.data.processing_status as string;
  }

  if (!eventId) {
    throw new Error("The payment webhook event has no recorded identity.");
  }

  // Claim with a fresh secret token. The database decides lease validity
  // using its own clock; an expired processing event may be reclaimed.
  const claimToken = crypto.randomUUID();
  const claim = await service.rpc("claim_payment_event", {
    p_event_id: eventId,
    p_claim_token: claimToken,
    p_lease_seconds: 300,
    p_max_attempts: 8,
  });
  if (claim.error) {
    throw new Error("The Flutterwave webhook event could not be claimed.");
  }
  if (claim.data !== true) {
    return response(context.requestId, 202, "This Flutterwave webhook is already being processed or has exhausted automatic retries.", {
      duplicate: true,
      processing: true,
    });
  }

  try {
    // Re-query Flutterwave using our stored reference. Never trust the
    // webhook's amount, currency, status, email or transaction ID.
    const verified = await adapter.verifyByReference(payment.merchant_reference);
    try {
      assertFlutterwavePaymentMatches({
        reference: payment.merchant_reference,
        amountMinor: BigInt(String(payment.amount_minor)),
        currency: "NGN",
        customerEmail: payment.customer_email,
      }, verified);
    } catch {
      await markEventFailed(service, eventId, claimToken);
      await recordSecuritySignal(service, request, context.requestId, {
        eventType: "fraud_signal",
        severity: "high",
        riskScore: 92,
        provider: "flutterwave",
        reason: "webhook_amount_currency_reference_or_customer_mismatch",
        providerTransactionId: webhookEvent.providerTransactionId,
        reference: webhookEvent.reference,
        affectedUserId: payment.user_id,
      });
      return response(context.requestId, 200, "Webhook details did not match the server-verified payment. No gift value was issued.", {
        processed: false,
      });
    }

    if (String(verified.id) !== webhookEvent.providerTransactionId) {
      await markEventFailed(service, eventId, claimToken);
      await recordSecuritySignal(service, request, context.requestId, {
        eventType: "fraud_signal",
        severity: "critical",
        riskScore: 98,
        provider: "flutterwave",
        reason: "provider_transaction_id_mismatch",
        providerTransactionId: webhookEvent.providerTransactionId,
        reference: webhookEvent.reference,
        affectedUserId: payment.user_id,
      });
      return response(context.requestId, 200, "Webhook details did not match the server-verified transaction identity. No value was issued.", { processed: false });
    }

    const isTopUp = payment.payment_purpose === "redemption_top_up";
    const verifiedStatus = verified.status.toLowerCase();
    if (isTopUp && ["failed","abandoned","cancelled"].includes(verifiedStatus)) {
      const failureResult = await service.rpc("fail_flutterwave_redemption_top_up_payment", {
        p_payment_transaction_id: payment.id,
        p_verified_reference: verified.reference,
          p_verified_amount_minor: verified.amountMinor.toString(),
          p_verified_currency: verified.currency,
          p_verified_customer_email: verified.customerEmail,
          p_provider_transaction_id: String(verified.id),
          p_failure_reason: "provider_payment_failed",
      });
      if (failureResult.error || !failureResult.data) {
        throw new Error("Verified recipient payment failure could not release the reserved gift contribution.");
      }
      const finishFailure = await service.rpc("complete_payment_event", {
        p_event_id: eventId,
        p_claim_token: claimToken,
      });
      if (finishFailure.error || finishFailure.data !== true) {
        throw new Error("The failed-payment webhook event could not be completed by its current claim.");
      }
      return response(context.requestId, 200,
        "The provider confirmed that the recipient's additional payment failed. The reserved gift contribution has been released.", {
          processed: true,
          payment_transaction_id: payment.id,
          quote_id: payment.related_entity_id,
          settlement: failureResult.data,
        });
    }
    if (!(verified.status === "successful" || verified.status === "succeeded")) {
      await markEventFailed(service, eventId, claimToken);
      return response(context.requestId, 500, "The provider has not returned a final payment result. The webhook may be retried.");
    }
    const confirmation = await service.rpc(
      isTopUp ? "confirm_flutterwave_redemption_top_up_payment" : "confirm_flutterwave_gift_payment",
      {
        p_payment_transaction_id: payment.id,
        p_verified_reference: verified.reference,
        p_verified_amount_minor: verified.amountMinor.toString(),
        p_verified_currency: verified.currency,
        p_verified_customer_email: verified.customerEmail,
        p_provider_transaction_id: String(verified.id),
      },
    );
    if (confirmation.error || !confirmation.data) {
      throw new Error(isTopUp
        ? "Atomic recipient top-up settlement could not be confirmed."
        : "Atomic Flutterwave gift funding could not be confirmed.");
    }

    const giftActivation = isTopUp ? null : await activatePaidGiftCredentials(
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
      description: isTopUp
        ? "A signed Flutterwave charge.completed webhook was independently verified and the recipient's exact shortfall payment and approved quote were settled atomically."
        : "A signed Flutterwave charge.completed webhook was independently verified and gift funding was confirmed atomically.",
      request: {
        requestId: context.requestId,
        correlationId: context.requestId,
        method: request.method,
        path: new URL(request.url).pathname,
      },
      metadata: {
        provider: "flutterwave",
        provider_transaction_id: String(verified.id),
        webhook_event_id: webhookEvent.webhookEventId,
        ...(isTopUp ? {
          quote_id: payment.related_entity_id,
          amount_minor: String(payment.amount_minor),
          currency: "NGN",
        } : {
          gift_id: payment.related_entity_id,
          amount_minor: String(payment.amount_minor),
          currency: "NGN",
          credential_outbox_id: giftActivation?.outboxId,
          credential_outbox_status: giftActivation?.outboxStatus,
        }),
      },
    });

    const finish = await service.rpc("complete_payment_event", {
      p_event_id: eventId,
      p_claim_token: claimToken,
    });
    if (finish.error || finish.data !== true) {
      throw new Error("The Flutterwave webhook event could not be completed by its current claim.");
    }

    return response(context.requestId, 200,
      isTopUp
        ? "Flutterwave recipient top-up payment verified and approved redemption quote settled."
        : "Flutterwave payment verified and Rewario gift funded.", {
        processed: true,
        payment_transaction_id: payment.id,
        ...(isTopUp ? { quote_id: payment.related_entity_id, settlement: confirmation.data } : {
          gift_id: payment.related_entity_id,
          funding: confirmation.data,
          gift_activation: { status: "activated", credential_delivery: giftActivation?.outboxStatus },
        }),
      });
  } catch (error) {
    try {
      await markEventFailed(service, eventId, claimToken);
    } catch {
      // Preserve the original provider/funding failure; a retry can reconcile.
    }
    throw error;
  }
}, {
  functionName: "flutterwave-webhook",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
