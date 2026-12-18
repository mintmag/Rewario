/**
 * Rewario — Verify Paystack Gift Payment.
 *
 * The browser callback is never treated as proof of payment.
 * Rewario verifies the transaction directly with Paystack and only then
 * invokes the restricted atomic database funding function.
 */

import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createPaystackAdapter } from "../_shared/payment-providers/paystack.ts";
import {
  getUserRateLimitIdentifier,
  requireRateLimit,
  type RateLimitPolicy,
} from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import {
  createSupabaseServiceRoleClient,
  createSupabaseUserClient,
} from "../_shared/supabase.ts";
import {
  assertObject,
  parseJsonRequest,
  requiredUuid,
  ValidationError,
} from "../_shared/validation.ts";
import { jsonResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = {
  name: "verify-gift-payment",
  limit: 12,
  windowSeconds: 300,
};

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 8 * 1024);
  assertObject(body);
  if (Object.keys(body).some((key) => key !== "payment_transaction_id")) {
    throw new ValidationError("The payment verification request contains unsupported fields.");
  }
  const paymentId = requiredUuid(body, "payment_transaction_id");

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const paymentResult = await service.from("payment_transactions")
    .select("id,user_id,provider_id,amount_minor,currency_code,currency_exponent,status,merchant_reference,provider_reference,payment_purpose,related_entity_type,related_entity_id,customer_email")
    .eq("id", paymentId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (paymentResult.error || !paymentResult.data) {
    return jsonResponse({
      success: false,
      message: "The requested payment was not found.",
      error: { code: "PAYMENT_NOT_FOUND", message: "The requested payment was not found." },
      requestId: context.requestId,
    }, { status: 404, requestId: context.requestId });
  }

  const payment = paymentResult.data;
  if (
    payment.payment_purpose !== "gift_purchase" ||
    payment.related_entity_type !== "gift" ||
    !payment.related_entity_id ||
    !payment.provider_id ||
    payment.currency_code.trim() !== "NGN" ||
    payment.currency_exponent !== 2 ||
    !payment.provider_reference ||
    payment.provider_reference !== payment.merchant_reference ||
    !payment.customer_email
  ) {
    throw new Error("The payment record does not satisfy Rewario gift-payment requirements.");
  }

  const providerResult = await service.from("payment_providers")
    .select("provider_code")
    .eq("id", payment.provider_id)
    .maybeSingle();
  if (providerResult.error || providerResult.data?.provider_code !== "paystack") {
    throw new Error("The payment is not assigned to Paystack.");
  }

  if (!["pending", "processing", "succeeded"].includes(payment.status)) {
    return jsonResponse({
      success: true,
      message: "This payment is not in a verifiable state.",
      data: {
        payment_transaction_id: payment.id,
        reference: payment.merchant_reference,
        status: payment.status,
        funded: false,
      },
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  }

  const verified = await createPaystackAdapter().verify(payment.provider_reference);
  const amountMinor = BigInt(String(payment.amount_minor));

  if (
    verified.reference !== payment.merchant_reference ||
    BigInt(verified.amount) !== amountMinor ||
    verified.currency.trim().toUpperCase() !== "NGN" ||
    !verified.customerEmail ||
    verified.customerEmail.trim().toLowerCase() !== payment.customer_email.trim().toLowerCase()
  ) {
    throw new Error("Paystack verification details do not match the original Rewario payment.");
  }

  if (verified.status !== "success") {
    return jsonResponse({
      success: true,
      message: "Paystack has not confirmed this payment as successful. No gift value has been issued.",
      data: {
        payment_transaction_id: payment.id,
        reference: payment.merchant_reference,
        provider_status: verified.status,
        payment_status: payment.status,
        funded: false,
      },
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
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
    // The RPC is atomic. A retry can safely reconcile a committed result.
    throw new Error("Paystack confirmed the payment, but Rewario could not yet complete gift funding. Retry verification; no partial funding is accepted.");
  }

  const audit = createAuditService(service);
  await audit.record({
    category: "payment",
    action: "verified",
    outcome: "success",
    actor: { type: "customer", id: user.id },
    resource: {
      type: "payment_transaction",
      id: payment.id,
      name: payment.merchant_reference,
    },
    description: "Paystack payment was verified server-to-server and gift funding was confirmed atomically.",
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
    },
  });

  return jsonResponse({
    success: true,
    message: "Payment verified. Your Rewario gift has been funded.",
    data: confirmation.data,
    requestId: context.requestId,
  }, { status: 200, requestId: context.requestId });
}, {
  functionName: "verify-payment",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
