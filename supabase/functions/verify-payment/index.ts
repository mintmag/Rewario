/**
 * Rewario — Verify Gift Payment. Paystack and explicitly selected Flutterwave
 * payments are verified with their own server-side provider adapters.
 *
 * The browser callback is never treated as proof of payment.
 * Rewario verifies the transaction directly with its assigned provider and
 * only then invokes that provider's restricted atomic funding function.
 */

import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { activatePaidGiftCredentials } from "../_shared/gift-activation.ts";
import { createPaystackAdapter } from "../_shared/payment-providers/paystack.ts";
import { createFlutterwaveAdapter } from "../_shared/payment-providers/flutterwave.ts";
import {
  assertFlutterwavePaymentMatches,
  assertPaystackPaymentMatches,
} from "../_shared/payment-validation.ts";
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
  const providerCode = providerResult.data?.provider_code;
  if (providerResult.error || (providerCode !== "paystack" && providerCode !== "flutterwave")) {
    throw new Error("The payment is not assigned to a supported collection provider.");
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

  const amountMinor = BigInt(String(payment.amount_minor));
  let verifiedReference: string;
  let verifiedAmountMinor: bigint;
  let verifiedCurrency: string;
  let verifiedCustomerEmail: string | null;
  let verifiedProviderTransactionId: string;
  let providerStatus: string;

  if (providerCode === "paystack") {
    const verified = await createPaystackAdapter().verify(payment.provider_reference);
    assertPaystackPaymentMatches({
      reference: payment.merchant_reference,
      amountMinor,
      currency: "NGN",
      customerEmail: payment.customer_email,
    }, verified);
    verifiedReference = verified.reference;
    verifiedAmountMinor = BigInt(verified.amount);
    verifiedCurrency = verified.currency;
    verifiedCustomerEmail = verified.customerEmail;
    verifiedProviderTransactionId = String(verified.id);
    providerStatus = verified.status;
  } else {
    const verified = await createFlutterwaveAdapter().verifyByReference(payment.provider_reference);
    assertFlutterwavePaymentMatches({
      reference: payment.merchant_reference,
      amountMinor,
      currency: "NGN",
      customerEmail: payment.customer_email,
    }, verified);
    verifiedReference = verified.reference;
    verifiedAmountMinor = verified.amountMinor;
    verifiedCurrency = verified.currency;
    verifiedCustomerEmail = verified.customerEmail;
    verifiedProviderTransactionId = String(verified.id);
    providerStatus = verified.status;
  }

  const isSuccessful = providerCode === "paystack"
    ? providerStatus === "success"
    : providerStatus === "successful" || providerStatus === "succeeded";
  if (!isSuccessful) {
    return jsonResponse({
      success: true,
      message: `${providerCode} has not confirmed this payment as successful. No gift value has been issued.`,
      data: {
        payment_transaction_id: payment.id,
        reference: payment.merchant_reference,
        provider_status: providerStatus,
        payment_status: payment.status,
        provider: providerCode,
        funded: false,
      },
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  }

  const compositionResult = await service.from("digital_gift_compositions")
    .select("route")
    .eq("gift_id", payment.related_entity_id)
    .maybeSingle();
  if (compositionResult.error) {
    throw new Error("The digital gift composition could not be loaded for payment confirmation.");
  }
  const isMerchantProductGift = compositionResult.data?.route === "merchant_product";
  const rpcName = providerCode === "paystack"
    ? (isMerchantProductGift ? "confirm_paystack_merchant_product_gift_payment" : "confirm_paystack_gift_payment")
    : (isMerchantProductGift ? "confirm_flutterwave_merchant_product_gift_payment" : "confirm_flutterwave_gift_payment");
  const confirmation = await service.rpc(rpcName, {
    p_payment_transaction_id: payment.id,
    p_verified_reference: verifiedReference,
    p_verified_amount_minor: verifiedAmountMinor.toString(),
    p_verified_currency: verifiedCurrency,
    p_verified_customer_email: verifiedCustomerEmail,
    p_provider_transaction_id: verifiedProviderTransactionId,
  });

  if (confirmation.error || !confirmation.data) {
    throw new Error(`${providerCode} confirmed the payment, but Rewario could not yet complete gift funding. Retry verification; no partial funding is accepted.`);
  }

  const giftActivation = await activatePaidGiftCredentials(
    service,
    payment.related_entity_id,
  );

  const audit = createAuditService(service);
  await audit.record({
    category: "payment",
    action: "payment_confirmed",
    outcome: "success",
    actor: { type: "customer", id: user.id },
    resource: {
      type: "payment",
      id: payment.id,
      name: payment.merchant_reference,
    },
    description: isMerchantProductGift
      ? `${providerCode} payment was verified server-to-server and a merchant collection order was created without issuing Rewario Credits.`
      : `${providerCode} payment was verified server-to-server and gift Credits funding was confirmed atomically.`,
    request: {
      requestId: context.requestId,
      correlationId: context.requestId,
      method: request.method,
      path: new URL(request.url).pathname,
    },
    metadata: {
      provider: providerCode,
      provider_transaction_id: verifiedProviderTransactionId,
      gift_id: payment.related_entity_id,
      amount_minor: String(payment.amount_minor),
      currency: "NGN",
      credential_outbox_id: giftActivation.outboxId,
      credential_outbox_status: giftActivation.outboxStatus,
    },
  });

  return jsonResponse({
    success: true,
    message: isMerchantProductGift
      ? "Payment verified. Your merchant collection request has been created."
      : "Payment verified. Your Rewario Credits gift has been funded.",
    data: { payment_confirmation: confirmation.data, gift_activation: { status: "activated", credential_delivery: giftActivation.outboxStatus } },
    requestId: context.requestId,
  }, { status: 200, requestId: context.requestId });
}, {
  functionName: "verify-payment",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
