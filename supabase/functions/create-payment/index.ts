/**
 * Rewario — Create Paystack Gift Payment.
 *
 * Authenticated, server-side payment orchestration.
 * The browser never supplies amount, currency, sender identity, provider,
 * or customer email. Those values are loaded from verified server records.
 */

import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import {
  beginIdempotentOperation,
  completeIdempotentOperation,
  failIdempotentOperation,
  type IdempotencyExecution,
} from "../_shared/idempotency.ts";
import { createPaystackAdapter } from "../_shared/payment-providers/paystack.ts";
import {
  isPaystackCheckoutUrl,
  resolvePaystackProviderReference,
} from "../_shared/payment-validation.ts";
import {
  getUserRateLimitIdentifier,
  requireRateLimit,
  type RateLimitPolicy,
} from "../_shared/rate-limit.ts";
import {
  createSupabaseIdempotencyStore,
  createSupabaseRateLimitStore,
} from "../_shared/persistent-stores.ts";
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
  name: "create-gift-payment",
  limit: 6,
  windowSeconds: 300,
};

const METHODS = new Set([
  "card",
  "bank_transfer",
  "bank_account",
  "ussd",
  "mobile_money",
  "other",
]);

interface GiftRow {
  id: string;
  sender_user_id: string;
  country_id: string;
  currency_code: string;
  currency_exponent: number;
  original_value_minor: string | number;
  status: string;
  payment_transaction_id: string | null;
  recipient_email: string | null;
}

interface PaymentRow {
  id: string;
  user_id: string;
  provider_id: string | null;
  provider_config_id: string | null;
  amount_minor: string | number;
  currency_code: string;
  currency_exponent: number;
  payment_method: string;
  status: string;
  merchant_reference: string;
  provider_reference: string | null;
  related_entity_type: string | null;
  related_entity_id: string | null;
  customer_email: string | null;
  provider_response_summary: Record<string, unknown>;
}

function readEnv(name: string): string | undefined {
  try {
    return Deno.env.get(name)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function idempotencyKey(request: Request): string {
  const value = request.headers.get("Idempotency-Key")?.trim();
  if (!value || value.length < 16 || value.length > 200 ||
      !/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw new ValidationError("A valid Idempotency-Key header is required.", [{
      path: "headers.Idempotency-Key",
      message: "Provide a unique key containing 16–200 safe characters.",
    }]);
  }
  return value;
}

function parseInput(body: unknown): { giftId: string; paymentMethod: string } {
  assertObject(body);
  const keys = Object.keys(body);
  if (keys.some((key) => !["gift_id", "payment_method"].includes(key))) {
    throw new ValidationError("The payment request contains unsupported fields.");
  }
  const giftId = requiredUuid(body, "gift_id");
  const method = body.payment_method;
  if (typeof method !== "string" || !METHODS.has(method)) {
    throw new ValidationError("Select a supported payment method.", [{
      path: "payment_method",
      message: "The payment method is not supported.",
    }]);
  }
  return { giftId, paymentMethod: method };
}

function makeReference(): string {
  return `RW${crypto.randomUUID().replaceAll("-", "")}`;
}

function checkoutChannels(publicConfig: unknown): string[] | undefined {
  if (!publicConfig || typeof publicConfig !== "object" ||
      Array.isArray(publicConfig)) return undefined;
  const value = (publicConfig as Record<string, unknown>).channels;
  if (!Array.isArray(value)) return undefined;
  const allowed = new Set(["card", "bank", "ussd", "qr", "mobile_money", "bank_transfer"]);
  const channels = value.filter((item): item is string =>
    typeof item === "string" && allowed.has(item));
  return channels.length ? [...new Set(channels)] : undefined;
}

function publicPayment(payment: PaymentRow, checkoutUrl: string) {
  return {
    payment_transaction_id: payment.id,
    reference: payment.merchant_reference,
    status: payment.status,
    amount_minor: String(payment.amount_minor),
    currency: payment.currency_code.trim(),
    checkout_url: checkoutUrl,
    provider: "paystack",
  };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 16 * 1024);
  const input = parseInput(body);
  const key = idempotencyKey(request);

  if (!user.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)) {
    throw new ValidationError("A valid email address is required on your Rewario account.");
  }
  const authUser = user as typeof user & { email_confirmed_at?: string | null };
  if (!authUser.email_confirmed_at) {
    throw new ValidationError("Verify your Rewario account email before making a payment.");
  }

  const callbackUrl = readEnv("PAYSTACK_CALLBACK_URL");
  if (callbackUrl) {
    let parsed: URL;
    try { parsed = new URL(callbackUrl); } catch {
      throw new Error("The Paystack callback URL is not configured correctly.");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("The Paystack callback URL must use HTTPS.");
    }
  }

  const service = createSupabaseServiceRoleClient();
  const rateStore = createSupabaseRateLimitStore(service);
  const idemStore = createSupabaseIdempotencyStore(service);
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: rateStore,
  });

  const requestFingerprint = { gift_id: input.giftId, payment_method: input.paymentMethod };
  const decision = await beginIdempotentOperation<ReturnType<typeof publicPayment>>({
    key,
    operation: "create-paystack-gift-payment",
    userId: user.id,
    requestBody: requestFingerprint,
    store: idemStore,
  });

  if (decision.status === "replay") {
    return jsonResponse({
      success: true,
      message: "Payment checkout already created.",
      data: decision.responseBody,
      requestId: context.requestId,
    }, { status: decision.responseStatus, requestId: context.requestId });
  }

  const execution: IdempotencyExecution<unknown> = decision;
  let paymentMayHaveCommitted = false;

  try {
    const giftResult = await service
      .from("digital_gifts")
      .select("id,sender_user_id,country_id,currency_code,currency_exponent,original_value_minor,status,payment_transaction_id,recipient_email")
      .eq("id", input.giftId)
      .eq("sender_user_id", user.id)
      .maybeSingle();

    if (giftResult.error || !giftResult.data) {
      throw new ValidationError("The requested gift draft was not found.");
    }
    const gift = giftResult.data as GiftRow;

    if (gift.currency_code.trim() !== "NGN" || gift.currency_exponent !== 2) {
      throw new ValidationError("Only Nigerian naira gift payments are currently available.");
    }
    if (!["draft", "payment_pending"].includes(gift.status)) {
      throw new ValidationError("This gift is not awaiting payment.");
    }

    let payment: PaymentRow | null = null;

    // Recover an existing payment for this gift before creating anything new.
    if (gift.payment_transaction_id) {
      const existing = await service.from("payment_transactions")
        .select("id,user_id,provider_id,provider_config_id,amount_minor,currency_code,currency_exponent,payment_method,status,merchant_reference,provider_reference,related_entity_type,related_entity_id,customer_email,provider_response_summary")
        .eq("id", gift.payment_transaction_id)
        .eq("user_id", user.id)
        .maybeSingle();
      if (existing.error || !existing.data) {
        throw new Error("The gift's existing payment record could not be verified.");
      }
      payment = existing.data as PaymentRow;
    } else {
      const existing = await service.from("payment_transactions")
        .select("id,user_id,provider_id,provider_config_id,amount_minor,currency_code,currency_exponent,payment_method,status,merchant_reference,provider_reference,related_entity_type,related_entity_id,customer_email,provider_response_summary")
        .eq("user_id", user.id)
        .eq("related_entity_type", "gift")
        .eq("related_entity_id", gift.id)
        .eq("payment_purpose", "gift_purchase")
        .in("status", ["created", "pending", "processing"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (existing.error) throw new Error("Unable to reconcile an existing gift payment.");
      if (existing.data) payment = existing.data as PaymentRow;
    }

    let providerConfig: Record<string, unknown> | null = null;
    let providerId: string;

    if (payment) {
      if (
        payment.user_id !== user.id ||
        payment.related_entity_type !== "gift" ||
        payment.related_entity_id !== gift.id ||
        String(payment.amount_minor) !== String(gift.original_value_minor) ||
        payment.currency_code.trim() !== "NGN" ||
        payment.payment_method !== input.paymentMethod ||
        !payment.provider_id ||
        !["created", "pending", "processing"].includes(payment.status)
      ) {
        throw new ValidationError("An existing payment is already associated with this gift. Continue using its original payment method.");
      }
      providerId = payment.provider_id;
      const providerResult = await service.from("payment_providers")
        .select("id,provider_code")
        .eq("id", providerId)
        .maybeSingle();
      if (providerResult.error || providerResult.data?.provider_code !== "paystack") {
        throw new ValidationError("This gift payment is assigned to a different provider. Continue with its original provider flow.");
      }
      if (!payment.provider_config_id) {
        throw new Error("The original payment provider configuration is missing.");
      }
      const configResult = await service.from("payment_provider_configs")
        .select("id,public_config,is_enabled,maintenance_mode")
        .eq("id", payment.provider_config_id)
        .maybeSingle();
      if (configResult.error || !configResult.data) {
        throw new Error("The original payment provider configuration is unavailable.");
      }
      providerConfig = configResult.data as Record<string, unknown>;

      // Recover a payment row whose reference reservation was interrupted.
      const reservedReference = resolvePaystackProviderReference(
        payment.merchant_reference,
        payment.provider_reference,
      );
      if (!payment.provider_reference) {
        const referenceUpdate = await service.from("payment_transactions")
          .update({ provider_reference: reservedReference })
          .eq("id", payment.id)
          .is("provider_reference", null)
          .select("id")
          .maybeSingle();
        if (referenceUpdate.error || !referenceUpdate.data) {
          const referenceCheck = await service.from("payment_transactions")
            .select("provider_reference")
            .eq("id", payment.id)
            .maybeSingle();
          if (
            referenceCheck.error ||
            referenceCheck.data?.provider_reference !== reservedReference
          ) {
            throw new Error("The original payment reference could not be recovered.");
          }
        }
        payment.provider_reference = reservedReference;
      }
    } else {
      const configResult = await service.from("payment_provider_configs")
        .select("id,provider_id,public_config,is_enabled,maintenance_mode,minimum_amount_minor,maximum_amount_minor")
        .eq("country_id", gift.country_id)
        .eq("currency_code", "NGN")
        .eq("payment_method", input.paymentMethod)
        .eq("is_primary", true)
        .eq("is_enabled", true)
        .order("priority", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (configResult.error || !configResult.data) {
        throw new ValidationError("This payment method is not currently available.");
      }
      providerConfig = configResult.data as Record<string, unknown>;
      providerId = String(providerConfig.provider_id);

      const providerResult = await service.from("payment_providers")
        .select("id,provider_code,is_active,maintenance_mode,supports_collections")
        .eq("id", providerId)
        .maybeSingle();
      if (providerResult.error || !providerResult.data ||
          providerResult.data.provider_code !== "paystack" ||
          !providerResult.data.is_active ||
          providerResult.data.maintenance_mode ||
          !providerResult.data.supports_collections ||
          providerConfig.maintenance_mode !== false) {
        throw new ValidationError("Paystack is not currently available for this payment method.");
      }

      const amountMinor = BigInt(String(gift.original_value_minor));
      if (amountMinor <= 0n || amountMinor > 9_223_372_036_854_775_807n) {
        throw new ValidationError("The gift amount is outside the supported payment range.");
      }
      if (providerConfig.minimum_amount_minor !== null &&
          providerConfig.minimum_amount_minor !== undefined &&
          amountMinor < BigInt(String(providerConfig.minimum_amount_minor))) {
        throw new ValidationError("The gift amount is below the minimum for this payment method.");
      }
      if (providerConfig.maximum_amount_minor !== null &&
          providerConfig.maximum_amount_minor !== undefined &&
          amountMinor > BigInt(String(providerConfig.maximum_amount_minor))) {
        throw new ValidationError("The gift amount exceeds the maximum for this payment method.");
      }

      const paymentInsert = await service.from("payment_transactions").insert({
        user_id: user.id,
        country_id: gift.country_id,
        provider_id: providerId,
        provider_config_id: providerConfig.id,
        currency_code: "NGN",
        currency_exponent: 2,
        amount_minor: amountMinor.toString(),
        payment_method: input.paymentMethod,
        payment_purpose: "gift_purchase",
        status: "created",
        merchant_reference: makeReference(),
        idempotency_key: execution.keyHash,
        related_entity_type: "gift",
        related_entity_id: gift.id,
        customer_email: user.email.toLowerCase(),
      }).select("id,user_id,provider_id,provider_config_id,amount_minor,currency_code,currency_exponent,payment_method,status,merchant_reference,provider_reference,related_entity_type,related_entity_id,customer_email,provider_response_summary").single();

      if (paymentInsert.error || !paymentInsert.data) {
        throw new Error("The payment record could not be created.");
      }
      payment = paymentInsert.data as PaymentRow;
      paymentMayHaveCommitted = true;

      // The provider reference is immutable once set. Rewario's generated
      // reference is also sent to Paystack, so both references match.
      const refUpdate = await service.from("payment_transactions")
        .update({ provider_reference: payment.merchant_reference })
        .eq("id", payment.id)
        .is("provider_reference", null)
        .select("id")
        .maybeSingle();
      if (refUpdate.error || !refUpdate.data) {
        throw new Error("The payment reference could not be reserved.");
      }
    }

    if (gift.payment_transaction_id !== payment.id || gift.status === "draft") {
      const giftUpdate = await service.from("digital_gifts")
        .update({
          payment_transaction_id: payment.id,
          status: "payment_pending",
        })
        .eq("id", gift.id)
        .eq("sender_user_id", user.id)
        .in("status", ["draft", "payment_pending"])
        .or(`payment_transaction_id.is.null,payment_transaction_id.eq.${payment.id}`)
        .select("id")
        .maybeSingle();
      if (giftUpdate.error || !giftUpdate.data) {
        throw new ValidationError("This gift has already been linked to another payment.");
      }
    }

    if (payment.status === "created") {
      const statusUpdate = await service.from("payment_transactions")
        .update({ status: "pending" })
        .eq("id", payment.id)
        .eq("status", "created")
        .select("id")
        .maybeSingle();
      if (statusUpdate.error || !statusUpdate.data) {
        throw new Error("The payment could not enter its pending state.");
      }
      payment.status = "pending";
    }

    let checkoutUrl: string | null = null;
    const storedCheckout = payment.provider_response_summary?.checkout_url;
    if (
      isPaystackCheckoutUrl(storedCheckout)
    ) {
      checkoutUrl = storedCheckout;
    } else {
      const adapter = createPaystackAdapter();
      try {
        const checkout = await adapter.initialize({
          reference: payment.merchant_reference,
          email: payment.customer_email ?? user.email.toLowerCase(),
          amountMinor: BigInt(String(payment.amount_minor)),
          currency: "NGN",
          callbackUrl,
          channels: checkoutChannels(providerConfig.public_config),
          metadata: {
            rewario_payment_id: payment.id,
            rewario_gift_id: gift.id,
            rewario_reference: payment.merchant_reference,
          },
        });
        checkoutUrl = checkout.authorizationUrl;

        // Persist the safe checkout URL before audit/idempotency completion.
        // A retry after an interrupted response can then reuse this same URL.
        const summaryUpdate = await service.from("payment_transactions")
          .update({
            provider_response_summary: {
              checkout_url: checkout.authorizationUrl,
              checkout_created_at: new Date().toISOString(),
              provider: "paystack",
            },
          })
          .eq("id", payment.id);
        if (summaryUpdate.error) {
          throw new Error("The checkout session could not be safely recorded.");
        }
      } catch {
        // The provider may have accepted the request before a network timeout.
        // Keep the same reference and payment row for reconciliation.
        paymentMayHaveCommitted = true;
        throw new Error("Paystack checkout could not be confirmed. Retry this same payment request; Rewario will reuse its original reference.");
      }
    }

    const audit = createAuditService(service);
    await audit.record({
      category: "payment",
      action: "payment_initiated",
      outcome: "success",
      actor: { type: "customer", id: user.id },
      resource: { type: "payment", id: payment.id, name: payment.merchant_reference },
      description: "Customer initialized a Paystack payment for a digital gift.",
      request: {
        requestId: context.requestId,
        correlationId: context.requestId,
        method: request.method,
        path: new URL(request.url).pathname,
      },
      metadata: {
        provider: "paystack",
        gift_id: gift.id,
        amount_minor: String(payment.amount_minor),
        currency: "NGN",
        payment_method: payment.payment_method,
      },
    });

    const responseData = publicPayment(payment, checkoutUrl!);
    await completeIdempotentOperation(execution, idemStore, 200, responseData);
    return jsonResponse({
      success: true,
      message: "Your secure Paystack checkout is ready.",
      data: responseData,
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  } catch (error) {
    if (!paymentMayHaveCommitted) {
      await failIdempotentOperation(execution, idemStore).catch(() => undefined);
    }
    throw error;
  }
}, {
  functionName: "create-payment",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
