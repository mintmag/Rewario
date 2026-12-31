/**
 * Rewario — Create Gift Payment.
 * The configured primary collection route is the default. Any enabled secondary route
 * may be explicitly selected when its server-side adapter is installed.
 *
 * Authenticated, server-side payment orchestration.
 * The browser may omit the provider to use the configured primary route or explicitly
 * choose an enabled adapter-backed route; it never supplies amount, currency, sender identity or customer email.
 */

import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { isGiftActivationConfigurationReady } from "../_shared/gift-activation.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import {
  beginIdempotentOperation,
  completeIdempotentOperation,
  failIdempotentOperation,
  type IdempotencyExecution,
} from "../_shared/idempotency.ts";
import { createPaystackAdapter } from "../_shared/payment-providers/paystack.ts";
import { createFlutterwaveAdapter, isFlutterwaveCheckoutUrl } from "../_shared/payment-providers/flutterwave.ts";
import { isPaymentAdapterRegistered } from "../_shared/payment-adapter-registry.ts";
import { isPaystackCheckoutUrl } from "../_shared/payment-validation.ts";
import {
  assertExistingGiftPaymentProvider,
  assertGiftPaymentProviderRoute,
  resolveRequestedGiftPaymentProvider,
} from "../_shared/payment-routing.ts";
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
import { jsonResponse, serviceUnavailableResponse } from "../_shared/response.ts";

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
  payment_purpose: string;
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

function parseInput(body: unknown): { giftId: string; paymentMethod: string; provider: string | null } {
  assertObject(body);
  const keys = Object.keys(body);
  if (keys.some((key) => !["gift_id", "payment_method", "provider"].includes(key))) {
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
  let provider: string | null;
  try {
    provider = body.provider === undefined || body.provider === null
      ? null
      : resolveRequestedGiftPaymentProvider(body.provider);
  } catch {
    throw new ValidationError("Select a supported payment provider.");
  }
  return { giftId, paymentMethod: method, provider };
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

function publicPayment(payment: PaymentRow, checkoutUrl: string, provider: string) {
  return {
    payment_transaction_id: payment.id,
    reference: payment.merchant_reference,
    status: payment.status,
    amount_minor: String(payment.amount_minor),
    currency: payment.currency_code.trim(),
    checkout_url: checkoutUrl,
    provider,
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

  const paystackCallbackUrl = readEnv("PAYSTACK_CALLBACK_URL");
  const flutterwaveRedirectUrl = readEnv("FLUTTERWAVE_REDIRECT_URL");
  for (const [name, value] of [
    ["PAYSTACK_CALLBACK_URL", paystackCallbackUrl],
    ["FLUTTERWAVE_REDIRECT_URL", flutterwaveRedirectUrl],
  ] as const) {
    if (!value) continue;
    let parsed: URL;
    try { parsed = new URL(value); } catch {
      throw new Error(`${name} is not configured correctly.`);
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      throw new Error(`${name} must be an HTTPS URL without embedded credentials.`);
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

  // Never start a provider checkout if Rewario cannot securely activate
  // the gift after payment. This prevents paid-but-unissued gift value.
  if (!isGiftActivationConfigurationReady()) {
    return serviceUnavailableResponse(
      "Secure gift activation is temporarily unavailable. Payment checkout has not been started.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  }

  const requestFingerprint = {
    gift_id: input.giftId,
    payment_method: input.paymentMethod,
    provider: input.provider ?? "configured_primary",
  };
  const decision = await beginIdempotentOperation<ReturnType<typeof publicPayment>>({
    key,
    operation: "create-gift-payment",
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
        .select("id,user_id,provider_id,provider_config_id,amount_minor,currency_code,currency_exponent,payment_method,status,payment_purpose,merchant_reference,provider_reference,related_entity_type,related_entity_id,customer_email,provider_response_summary")
        .eq("id", gift.payment_transaction_id)
        .eq("user_id", user.id)
        .maybeSingle();
      if (existing.error || !existing.data) {
        throw new Error("The gift's existing payment record could not be verified.");
      }
      payment = existing.data as PaymentRow;
    } else {
      const existing = await service.from("payment_transactions")
        .select("id,user_id,provider_id,provider_config_id,amount_minor,currency_code,currency_exponent,payment_method,status,payment_purpose,merchant_reference,provider_reference,related_entity_type,related_entity_id,customer_email,provider_response_summary")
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
    let providerCode: string;

    if (payment) {
      if (
        payment.user_id !== user.id ||
        payment.related_entity_type !== "gift" ||
        payment.related_entity_id !== gift.id ||
        String(payment.amount_minor) !== String(gift.original_value_minor) ||
        payment.currency_code.trim() !== "NGN" ||
        payment.payment_method !== input.paymentMethod ||
        !payment.provider_id ||
        payment.payment_purpose !== "gift_purchase" ||
        !["created", "pending", "processing"].includes(payment.status)
      ) {
        throw new ValidationError("An existing payment is already associated with this gift. Continue using its original payment method.");
      }
      providerId = payment.provider_id;
      const providerResult = await service.from("payment_providers")
        .select("id,provider_code")
        .eq("id", providerId)
        .maybeSingle();
      if (providerResult.error || !providerResult.data) {
        throw new ValidationError("This gift payment is assigned to an unsupported provider.");
      }
      try {
        assertExistingGiftPaymentProvider(providerResult.data.provider_code, input.provider);
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : "This gift payment provider is invalid.");
      }
      providerCode = providerResult.data.provider_code;
      if (!isPaymentAdapterRegistered(providerCode)) {
        throw new ValidationError("The original gateway adapter is unavailable. Support must reconcile this payment; do not start a second payment.");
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
      const reservedReference = payment.merchant_reference;
      if (payment.provider_reference !== null && payment.provider_reference !== reservedReference) {
        throw new ValidationError("The original provider reference cannot be changed.");
      }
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
      let selectedPrimaryConfigId: string | null = null;
      if (input.provider === null) {
        const primaryRoute = await service.from("payment_provider_configs")
          .select("id,provider_id")
          .eq("country_id", gift.country_id)
          .eq("currency_code", "NGN")
          .eq("payment_method", input.paymentMethod)
          .eq("is_primary", true)
          .eq("is_enabled", true)
          .eq("maintenance_mode", false)
          .maybeSingle();
        if (primaryRoute.error || !primaryRoute.data) {
          throw new ValidationError("No primary payment gateway is currently configured for this payment method.");
        }
        selectedPrimaryConfigId = String(primaryRoute.data.id);
        providerId = String(primaryRoute.data.provider_id);
      } else {
        const selectedProvider = await service.from("payment_providers")
          .select("id")
          .eq("provider_code", input.provider)
          .maybeSingle();
        if (selectedProvider.error || !selectedProvider.data) {
          throw new ValidationError("The selected payment gateway is not registered.");
        }
        providerId = String(selectedProvider.data.id);
      }

      const providerResult = await service.from("payment_providers")
        .select("id,provider_code,is_active,maintenance_mode,supports_collections")
        .eq("id", providerId)
        .maybeSingle();
      if (providerResult.error || !providerResult.data ||
          !providerResult.data.is_active ||
          providerResult.data.maintenance_mode ||
          !providerResult.data.supports_collections) {
        throw new ValidationError("The selected payment gateway is not currently available.");
      }
      providerCode = String(providerResult.data.provider_code);
      if (!isPaymentAdapterRegistered(providerCode)) {
        throw new ValidationError("This gateway is registered but its secure checkout adapter has not yet been installed.");
      }

      let configQuery = service.from("payment_provider_configs")
        .select("id,provider_id,public_config,is_enabled,maintenance_mode,minimum_amount_minor,maximum_amount_minor,is_primary")
        .eq("country_id", gift.country_id)
        .eq("provider_id", providerId)
        .eq("currency_code", "NGN")
        .eq("payment_method", input.paymentMethod)
        .eq("is_enabled", true)
        .eq("maintenance_mode", false);
      if (selectedPrimaryConfigId) configQuery = configQuery.eq("id", selectedPrimaryConfigId).eq("is_primary", true);
      const configResult = await configQuery
        .order("priority", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (configResult.error || !configResult.data) {
        throw new ValidationError("This payment method is not enabled for the selected gateway.");
      }
      providerConfig = configResult.data as Record<string, unknown>;
      try {
        assertGiftPaymentProviderRoute(
          providerCode,
          providerResult.data,
          providerConfig as { is_enabled: boolean; maintenance_mode: boolean; is_primary: boolean },
        );
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : "The selected payment route is unavailable.");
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

      // The database serializes all reservations on the gift row. If another
      // request won the race, this RPC returns that canonical payment instead
      // of creating a second provider attempt.
      const reservation = await service.rpc("reserve_digital_gift_payment", {
        p_user_id: user.id,
        p_gift_id: gift.id,
        p_provider_config_id: String(providerConfig.id),
        p_payment_method: input.paymentMethod,
        p_idempotency_key: execution.keyHash,
        p_customer_email: user.email.toLowerCase(),
      });

      if (reservation.error || !reservation.data) {
        throw new Error("The gift payment could not be atomically reserved.");
      }
      payment = reservation.data as PaymentRow;
      paymentMayHaveCommitted = true;

      // Always continue with the provider/configuration actually reserved by
      // the database. A concurrent request may have selected another route.
      if (!payment.provider_id || !payment.provider_config_id) {
        throw new Error("The reserved payment is missing its original provider route.");
      }
      const canonicalProvider = await service.from("payment_providers")
        .select("id,provider_code")
        .eq("id", payment.provider_id)
        .maybeSingle();
      if (canonicalProvider.error || !canonicalProvider.data ||
          !isPaymentAdapterRegistered(canonicalProvider.data.provider_code)) {
        throw new Error("The reserved payment provider could not be verified.");
      }
      providerCode = canonicalProvider.data.provider_code;
      providerId = payment.provider_id;

      const canonicalConfig = await service.from("payment_provider_configs")
        .select("id,public_config,is_enabled,maintenance_mode")
        .eq("id", payment.provider_config_id)
        .maybeSingle();
      if (canonicalConfig.error || !canonicalConfig.data) {
        throw new Error("The reserved payment configuration could not be verified.");
      }
      providerConfig = canonicalConfig.data as Record<string, unknown>;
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

    // Durable checkout state is independent from payment settlement. Claim it
    // before any provider network request; uncertain attempts are never retried.
    const initializationToken = crypto.randomUUID();
    const claimResult = await service.rpc("claim_payment_checkout_initialization", {
      p_payment_id: payment.id,
      p_claim_token: initializationToken,
      p_lease_seconds: 90,
    });
    if (claimResult.error || !claimResult.data) {
      throw new Error("The checkout initialization state could not be safely claimed.");
    }

    type CheckoutInitialization = {
      initialization_status: "not_started" | "initializing" | "ready" | "unknown" | "rejected";
      claim_token: string | null;
      checkout_url: string | null;
      provider_code: string;
      provider_reference: string;
      attempt_count: number;
    };
    const initialization = (Array.isArray(claimResult.data)
      ? claimResult.data[0]
      : claimResult.data) as CheckoutInitialization | undefined;
    if (!initialization) {
      throw new Error("The checkout initialization state is unavailable.");
    }

    let checkoutUrl: string | null = null;
    if (initialization.initialization_status === "ready") {
      const storedUrl = initialization.checkout_url;
      const validStoredUrl = providerCode === "paystack"
        ? isPaystackCheckoutUrl(storedUrl)
        : providerCode === "flutterwave"
        ? isFlutterwaveCheckoutUrl(storedUrl)
        : false;
      if (!validStoredUrl) {
        throw new Error("The recorded checkout session failed provider validation.");
      }
      checkoutUrl = storedUrl;
    } else if (
      initialization.initialization_status !== "initializing" ||
      initialization.claim_token !== initializationToken
    ) {
      // Another request owns the lease, or the prior attempt is ambiguous.
      // Release only this HTTP idempotency execution; the payment reservation
      // and checkout state remain durable and unchanged.
      await failIdempotentOperation(execution, idemStore).catch(() => undefined);
      return jsonResponse({
        success: false,
        message: initialization.initialization_status === "unknown"
          ? "Your payment checkout could not be confirmed automatically and needs support review. Do not start another payment."
          : initialization.initialization_status === "rejected"
          ? "The payment provider rejected this checkout attempt. Support review is required."
          : "Your payment checkout is already being prepared. Please check again shortly.",
        data: {
          payment_transaction_id: payment.id,
          reference: payment.merchant_reference,
          checkout_initialization: initialization.initialization_status,
        },
        requestId: context.requestId,
      }, { status: 202, requestId: context.requestId });
    } else {
      try {
        if (providerCode === "paystack") {
          const checkout = await createPaystackAdapter().initialize({
            reference: initialization.provider_reference,
            email: payment.customer_email ?? user.email.toLowerCase(),
            amountMinor: BigInt(String(payment.amount_minor)),
            currency: "NGN",
            callbackUrl: paystackCallbackUrl,
            channels: checkoutChannels(providerConfig?.public_config),
            metadata: {
              rewario_payment_id: payment.id,
              rewario_gift_id: gift.id,
              rewario_reference: payment.merchant_reference,
            },
          });
          checkoutUrl = checkout.authorizationUrl;
        } else if (providerCode === "flutterwave") {
          if (!flutterwaveRedirectUrl) {
            throw new Error("Flutterwave redirect URL is not configured.");
          }
          const checkout = await createFlutterwaveAdapter().initialize({
            reference: initialization.provider_reference,
            email: payment.customer_email ?? user.email.toLowerCase(),
            amountMinor: BigInt(String(payment.amount_minor)),
            currency: "NGN",
            redirectUrl: flutterwaveRedirectUrl,
            metadata: {
              rewario_payment_id: payment.id,
              rewario_gift_id: gift.id,
              rewario_reference: payment.merchant_reference,
            },
          });
          checkoutUrl = checkout.checkoutUrl;
        }

        const completeResult = await service.rpc("complete_payment_checkout_initialization", {
          p_payment_id: payment.id,
          p_claim_token: initializationToken,
          p_checkout_url: checkoutUrl!,
        });
        if (completeResult.error || completeResult.data !== true) {
          // The database may have committed the URL even if its response was
          // lost. Read the durable state before deciding what the client sees.
          const reconcileResult = await service.rpc("claim_payment_checkout_initialization", {
            p_payment_id: payment.id,
            p_claim_token: crypto.randomUUID(),
            p_lease_seconds: 90,
          });
          const reconciled = reconcileResult.error || !reconcileResult.data
            ? undefined
            : (Array.isArray(reconcileResult.data)
              ? reconcileResult.data[0]
              : reconcileResult.data) as CheckoutInitialization;
          const reconciledUrl = reconciled?.checkout_url;
          const reconciledUrlValid = providerCode === "paystack"
            ? isPaystackCheckoutUrl(reconciledUrl)
            : isFlutterwaveCheckoutUrl(reconciledUrl);
          if (reconciled?.initialization_status === "ready" && typeof reconciledUrl === "string" && reconciledUrlValid) {
            checkoutUrl = reconciledUrl;
          } else {
            try {
              await service.rpc("mark_payment_checkout_initialization_unknown", {
                p_payment_id: payment.id,
                p_claim_token: initializationToken,
                p_error_code: "checkout_url_persistence_ambiguous",
              });
            } catch {
              // The durable lease will expire to unknown if this write is lost.
            }
            await failIdempotentOperation(execution, idemStore).catch(() => undefined);
            return jsonResponse({
              success: false,
              message: "The provider checkout result is uncertain and needs support review. Do not start another payment.",
              data: {
                payment_transaction_id: payment.id,
                reference: payment.merchant_reference,
                checkout_initialization: "unknown",
              },
              requestId: context.requestId,
            }, { status: 202, requestId: context.requestId });
          }
        }
      } catch {
        // Provider timeouts, resets, malformed responses and unexpected errors
        // are all ambiguous unless a provider-specific classifier proves a
        // definitive pre-creation rejection. Current adapters do not make
        // that distinction, so none is automatically retried.
        try {
          await service.rpc("mark_payment_checkout_initialization_unknown", {
            p_payment_id: payment.id,
            p_claim_token: initializationToken,
            p_error_code: "provider_initialization_ambiguous",
          });
        } catch {
          // The durable lease will expire to unknown if this write is lost.
        }
        await failIdempotentOperation(execution, idemStore).catch(() => undefined);
        return jsonResponse({
          success: false,
          message: "The provider checkout result is uncertain and needs support review. Do not start another payment.",
          data: {
            payment_transaction_id: payment.id,
            reference: payment.merchant_reference,
            checkout_initialization: "unknown",
          },
          requestId: context.requestId,
        }, { status: 202, requestId: context.requestId });
      }
    }

    if (!checkoutUrl) {
      throw new Error("The checkout URL is not available.");
    }

    const audit = createAuditService(service);
    await audit.record({
      category: "payment",
      action: "payment_initiated",
      outcome: "success",
      actor: { type: "customer", id: user.id },
      resource: { type: "payment", id: payment.id, name: payment.merchant_reference },
      description: `Customer initialized a ${providerCode} payment for a digital gift.`,
      request: {
        requestId: context.requestId,
        correlationId: context.requestId,
        method: request.method,
        path: new URL(request.url).pathname,
      },
      metadata: {
        provider: providerCode,
        gift_id: gift.id,
        amount_minor: String(payment.amount_minor),
        currency: "NGN",
        payment_method: payment.payment_method,
      },
    });

    const responseData = publicPayment(payment, checkoutUrl!, providerCode);
    await completeIdempotentOperation(execution, idemStore, 200, responseData);
    return jsonResponse({
      success: true,
      message: `Your secure ${providerCode} checkout is ready.`,
      data: responseData,
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  } catch (error) {
    if (!paymentMayHaveCommitted) {
      // A failed INSERT response is not proof that Postgres rolled back.
      // Reconcile by the immutable idempotency hash before releasing the
      // operation lease. If the lookup itself is uncertain, leave the lease
      // intact so the same key can recover after expiry rather than poisoning
      // a possibly committed payment as a terminal failure.
      let insertDefinitelyAbsent = false;
      try {
        const recovery = await service.from("payment_transactions")
          .select("id")
          .eq("idempotency_key", execution.keyHash)
          .eq("user_id", user.id)
          .eq("related_entity_type", "gift")
          .eq("related_entity_id", input.giftId)
          .eq("payment_purpose", "gift_purchase")
          .maybeSingle();

        if (!recovery.error && recovery.data) {
          paymentMayHaveCommitted = true;
        } else if (!recovery.error && !recovery.data) {
          insertDefinitelyAbsent = true;
        }
      } catch {
        // Unknown database outcome: do not mark the idempotency record failed.
      }

      if (insertDefinitelyAbsent) {
        await failIdempotentOperation(execution, idemStore).catch(() => undefined);
      }
    }
    throw error;
  }
}, {
  functionName: "create-payment",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
