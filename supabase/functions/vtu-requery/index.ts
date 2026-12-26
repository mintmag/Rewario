import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { jsonResponse } from "../_shared/response.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { assertObject, parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createVtpassAdapter, VTPASS_SANDBOX_BASE_URL } from "../_shared/vtu-providers/vtpass.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "vtu-status", limit: 12, windowSeconds: 300 };

function readEnv(name: string): string {
  try { return Deno.env.get(name)?.trim() ?? ""; } catch { return ""; }
}
function ensureProviderConfigured() {
  const environment = readEnv("VTPASS_ENVIRONMENT") || "sandbox";
  const expectedBase = environment === "live" ? "https://vtpass.com/api" : VTPASS_SANDBOX_BASE_URL;
  if (environment !== "sandbox" && environment !== "live") {
    throw new Error("VTpass environment configuration is invalid.");
  }
  const base = readEnv("VTPASS_BASE_URL");
  if (base && base !== expectedBase) throw new Error("VTpass base URL does not match the selected environment.");
  if (!readEnv("VTPASS_API_KEY") || !readEnv("VTPASS_PUBLIC_KEY") || !readEnv("VTPASS_SECRET_KEY")) {
    throw new Error("VTpass credentials for the selected environment have not been configured.");
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 4 * 1024);
  assertObject(body);
  if (Object.keys(body).some((key) => key !== "transaction_id") ||
      typeof body.transaction_id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.transaction_id)) {
    throw new ValidationError("A valid purchase reference is required.");
  }

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const found = await service.from("vtu_transactions")
    .select("id,user_id,provider_request_id,status,amount_minor,currency_code,provider_transaction_id")
    .eq("id", body.transaction_id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (found.error || !found.data) {
    return jsonResponse({
      success: false,
      message: "We could not find that purchase.",
      error: { code: "VTU_TRANSACTION_NOT_FOUND", message: "We could not find that purchase." },
      requestId: context.requestId,
    }, { status: 404, requestId: context.requestId });
  }

  const transaction = found.data;
  if (["succeeded","refunded"].includes(transaction.status)) {
    return jsonResponse({
      success: true,
      message: transaction.status === "succeeded" ? "Your purchase was successful." : "Your Rewario Credit has been returned.",
      data: { transaction_id: transaction.id, status: transaction.status, amount_minor: String(transaction.amount_minor), currency: "NGN" },
      requestId: context.requestId,
    }, { status: 200, requestId: context.requestId });
  }

  ensureProviderConfigured();
  let result;
  try {
    result = await createVtpassAdapter().requery(transaction.provider_request_id);
  } catch {
    return jsonResponse({
      success: true,
      message: "Your purchase is still being checked. Please try again shortly.",
      data: { transaction_id: transaction.id, status: "unknown", amount_minor: String(transaction.amount_minor), currency: "NGN" },
      requestId: context.requestId,
    }, { status: 202, requestId: context.requestId });
  }

  const providerStatus = result.status === "success" ? "succeeded"
    : result.status === "failed" ? "failed"
    : result.status === "pending" ? "processing" : "unknown";

  const recorded = await service.rpc("record_vtu_provider_outcome", {
    p_transaction_id: transaction.id,
    p_provider_status: providerStatus,
    p_provider_transaction_id: result.providerTransactionId,
    p_failure_code: result.status === "failed" ? result.providerCode : null,
    p_failure_message: result.status === "failed" ? result.description : null,
    p_response_summary: {
      provider: "vtpass",
      provider_code: result.providerCode.slice(0,32),
      provider_description: result.description.slice(0,240),
      provider_status: result.status,
      provider_transaction_id: result.providerTransactionId,
    },
  });

  if (recorded.error || !recorded.data) {
    return jsonResponse({
      success: true,
      message: "Your purchase status is being updated. Please check again shortly.",
      data: { transaction_id: transaction.id, status: "unknown", amount_minor: String(transaction.amount_minor), currency: "NGN" },
      requestId: context.requestId,
    }, { status: 202, requestId: context.requestId });
  }

  const finalStatus = (recorded.data as { status?: string }).status ?? "unknown";
  return jsonResponse({
    success: true,
    message: finalStatus === "succeeded" ? "Your purchase was successful."
      : finalStatus === "refunded" ? "The purchase could not be completed. Your Rewario Credit has been returned."
      : finalStatus === "processing" ? "Your purchase is still being processed."
      : "Your purchase is still being checked.",
    data: { transaction_id: transaction.id, status: finalStatus, amount_minor: String(transaction.amount_minor), currency: "NGN" },
    requestId: context.requestId,
  }, { status: finalStatus === "processing" || finalStatus === "unknown" ? 202 : 200, requestId: context.requestId });
}, { functionName: "vtu-requery", allowedMethods: ["POST"] });

Deno.serve(handler);
