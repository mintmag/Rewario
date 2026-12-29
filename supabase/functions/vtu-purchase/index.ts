import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { conflictResponse, jsonResponse } from "../_shared/response.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { assertObject, parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createVtpassAdapter, createVtpassRequestId, VTPASS_SANDBOX_BASE_URL } from "../_shared/vtu-providers/vtpass.ts";
import { sha256Hex } from "../_shared/security.ts";
import { createVtuPurchaseIntentHash } from "../_shared/transaction-spend.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "vtu-purchase", limit: 5, windowSeconds: 300 };

function readEnv(name: string): string {
  try { return Deno.env.get(name)?.trim() ?? ""; } catch { return ""; }
}
function requiredIdempotencyKey(request: Request): string {
  const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (key.length < 16 || key.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new ValidationError("A valid purchase reference is required.");
  }
  return key;
}
function parsePurchase(body: unknown) {
  assertObject(body);
  const allowed = ["service_type","network","recipient","amount_minor","product_code","authorization_token"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new ValidationError("The purchase details contain unsupported fields.");
  }
  const service = body.service_type;
  const network = body.network;
  if (service !== "airtime" && service !== "data") throw new ValidationError("Choose airtime or data.");
  if (!["mtn","airtel","glo","9mobile"].includes(String(network))) throw new ValidationError("Choose a supported mobile network.");
  if (!Number.isSafeInteger(body.amount_minor) || Number(body.amount_minor) < 5000 || Number(body.amount_minor) > 50000000) {
    throw new ValidationError("The purchase amount is outside the permitted range.");
  }
  if (service === "data" && (typeof body.product_code !== "string" || body.product_code.trim().length < 2 || body.product_code.trim().length > 100)) {
    throw new ValidationError("Choose a valid data bundle.");
  }
  if (service === "airtime" && body.product_code !== undefined && body.product_code !== null) {
    throw new ValidationError("Airtime purchases do not use a data bundle.");
  }
  if (typeof body.authorization_token !== "string" || !/^[a-f0-9]{64}$/.test(body.authorization_token)) throw new ValidationError("Confirm this purchase with your transaction PIN before continuing.");
  if (typeof body.recipient !== "string") throw new ValidationError("Enter a valid Nigerian mobile number.");
  const compact = body.recipient.trim().replace(/[\s().-]/g, "");
  let digits = compact.replace(/^\+/, "");
  if (digits.startsWith("234")) digits = "0" + digits.slice(3);
  if (!/^0(?:70|80|81|90|91)\d{8}$/.test(digits)) throw new ValidationError("Enter a valid 11-digit Nigerian mobile number.");
  return {
    serviceType: service as "airtime" | "data",
    network: network as "mtn" | "airtel" | "glo" | "9mobile",
    recipient: "+234" + digits.slice(1),
    recipientLocal: digits,
    amountMinor: Number(body.amount_minor),
    productCode: service === "data" ? (body.product_code as string).trim() : undefined,
    authorizationToken: body.authorization_token as string,
  };
}
function providerConfigReady(serviceType: "airtime" | "data"): void {
  if (readEnv("VTPASS_ENVIRONMENT") && readEnv("VTPASS_ENVIRONMENT") !== "sandbox") {
    throw new Error("VTpass live transactions are not enabled.");
  }
  const base = readEnv("VTPASS_BASE_URL");
  if (base && base !== VTPASS_SANDBOX_BASE_URL) throw new Error("VTpass sandbox configuration is invalid.");
  if (!readEnv("VTPASS_API_KEY") || !readEnv("VTPASS_SECRET_KEY") || (serviceType === "data" && !readEnv("VTPASS_PUBLIC_KEY"))) {
    throw new Error("VTpass sandbox access has not been configured yet.");
  }
}
function summary(result: { status: string; providerCode: string; description: string; providerTransactionId: string | null }) {
  return {
    provider: "vtpass",
    provider_code: result.providerCode.slice(0, 32),
    provider_description: result.description.slice(0, 240),
    provider_status: result.status,
    provider_transaction_id: result.providerTransactionId,
  };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 8 * 1024);
  const input = parsePurchase(body);
  const idempotencyKey = requiredIdempotencyKey(request);
  providerConfigReady(input.serviceType);

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const adapter = createVtpassAdapter();
  if (input.serviceType === "data") {
    const bundles = await adapter.getDataBundles(input.network);
    const selected = bundles.find((item) => item.code === input.productCode);
    if (!selected || Math.round(selected.amountNaira * 100) !== input.amountMinor) {
      throw new ValidationError("That data bundle is no longer available at the displayed price. Refresh the bundle list.");
    }
  }

  const requestId = createVtpassRequestId();
  const intentHash = await createVtuPurchaseIntentHash(user.id, input);
  const authorizationTokenHash = await sha256Hex(input.authorizationToken);
  const reservation = await service.rpc("reserve_authorized_vtu_purchase", {
    p_user_id: user.id,
    p_authorization_token_hash: authorizationTokenHash,
    p_intent_hash: intentHash,
    p_service_type: input.serviceType,
    p_network_code: input.network,
    p_recipient_phone: input.recipient,
    p_amount_minor: input.amountMinor,
    p_product_code: input.productCode ?? null,
    p_provider_request_id: requestId,
    p_idempotency_key: idempotencyKey,
  });
  if (reservation.error || !reservation.data) {
    const message = reservation.error?.message ?? "";
    if (/Insufficient Rewario Credit balance/i.test(message)) {
      throw new ValidationError("Your Rewario Credit balance is not enough for this purchase.");
    }
    throw new Error("We could not reserve this purchase. Your balance has not been charged.");
  }

  const reserved = reservation.data as {
    transaction_id?: string; request_id?: string; status: string;
    amount_minor?: number | string; replayed: boolean; insufficient_balance?: boolean;
  };
  if (reserved.insufficient_balance === true) {
    return conflictResponse(
      "Your Rewario Credit balance is not enough for this purchase. Add funds, then confirm the purchase again with your transaction PIN.",
      { requestId: context.requestId },
    );
  }
  const reserved = reservation.data as {
    transaction_id: string; request_id: string; status: string;
    amount_minor: number | string; replayed: boolean;
  };
  if (reserved.replayed && ["succeeded","refunded"].includes(reserved.status)) {
    return jsonResponse({
      success: true,
      message: reserved.status === "succeeded" ? "Your purchase was successful."
        : "This purchase could not be completed. Your Rewario Credit has been returned.",
      data: {
        transaction_id: reserved.transaction_id,
        status: reserved.status,
        amount_minor: String(reserved.amount_minor),
        currency: "NGN",
      },
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  }

  let result;
  try {
    // A replay must be reconciled first. Never submit the same purchase twice.
    if (reserved.replayed || reserved.status !== "reserved") {
      result = await adapter.requery(reserved.request_id);
    } else if (input.serviceType === "airtime") {
      result = await adapter.buyAirtime({
        network: input.network, phone: input.recipientLocal,
        amount: input.amountMinor / 100, requestId: reserved.request_id,
      });
    } else {
      result = await adapter.buyData({
        network: input.network, phone: input.recipientLocal,
        variationCode: input.productCode!,
        amount: input.amountMinor / 100, requestId: reserved.request_id,
      });
    }
  } catch {
    // The provider may have received the request. Preserve the debit and mark
    // unknown until the original request ID can be re-queried.
    await service.rpc("record_vtu_provider_outcome", {
      p_transaction_id: reserved.transaction_id,
      p_provider_status: "unknown",
      p_provider_transaction_id: null,
      p_failure_code: "VTPASS_OUTCOME_UNCERTAIN",
      p_failure_message: "The transaction is being checked. Please do not submit it again.",
      p_response_summary: { provider: "vtpass", outcome: "unknown" },
    });
    return jsonResponse({
      success: true,
      message: "Your purchase is being checked. Please do not pay again; check its status shortly.",
      data: { transaction_id: reserved.transaction_id, status: "unknown", amount_minor: String(reserved.amount_minor), currency: "NGN" },
      requestId: context.requestId,
    }, { status: 202, requestId: context.requestId });
  }

  const providerStatus = result.status === "success" ? "succeeded"
    : result.status === "failed" ? "failed"
    : result.status === "pending" ? "processing" : "unknown";

  const recorded = await service.rpc("record_vtu_provider_outcome", {
    p_transaction_id: reserved.transaction_id,
    p_provider_status: providerStatus,
    p_provider_transaction_id: result.providerTransactionId,
    p_failure_code: result.status === "failed" ? result.providerCode : null,
    p_failure_message: result.status === "failed" ? result.description : null,
    p_response_summary: summary(result),
  });
  if (recorded.error || !recorded.data) {
    // The database may be temporarily unavailable after provider submission.
    // The existing request ID remains durable for reconciliation.
    return jsonResponse({
      success: true,
      message: "Your purchase is being checked. Please do not submit it again.",
      data: { transaction_id: reserved.transaction_id, status: "unknown", amount_minor: String(reserved.amount_minor), currency: "NGN" },
      requestId: context.requestId,
    }, { status: 202, requestId: context.requestId });
  }

  const outcome = recorded.data as { status?: string };
  const finalStatus = outcome.status ?? "unknown";
  return jsonResponse({
    success: true,
    message: finalStatus === "succeeded" ? "Your purchase was successful."
      : finalStatus === "refunded" ? "The purchase could not be completed. Your Rewario Credit has been returned."
      : finalStatus === "processing" ? "Your purchase is being processed."
      : "Your purchase is being checked. Please do not submit it again.",
    data: {
      transaction_id: reserved.transaction_id,
      status: finalStatus,
      amount_minor: String(reserved.amount_minor),
      currency: "NGN",
    },
    requestId: context.requestId,
  }, { status: finalStatus === "processing" || finalStatus === "unknown" ? 202 : 200, requestId: context.requestId });
}, { functionName: "vtu-purchase", allowedMethods: ["POST"] });

Deno.serve(handler);
