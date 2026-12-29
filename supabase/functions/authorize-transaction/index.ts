import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { assertObject, parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { errorResponse, successResponse } from "../_shared/response.ts";
import { sha256Hex, generateSecureToken } from "../_shared/security.ts";
import { constantTimeHexEqual, deriveTransactionPinHash, isValidTransactionPin } from "../_shared/transaction-pin.ts";
import { createVtuPurchaseIntentHash } from "../_shared/transaction-spend.ts";
import { createVtpassAdapter } from "../_shared/vtu-providers/vtpass.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "authorize-transaction", limit: 5, windowSeconds: 300 };
const NETWORKS = new Set(["mtn", "airtel", "glo", "9mobile"]);

function readPepper(): string {
  try { return Deno.env.get("TRANSACTION_PIN_PEPPER")?.trim() ?? ""; } catch { return ""; }
}
function parseIntent(body: unknown) {
  assertObject(body);
  const allowed = ["intent_type","service_type","network","recipient","amount_minor","product_code","pin"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new ValidationError("The transaction confirmation contains unsupported details.");
  }
  if (body.intent_type !== "vtu_purchase") throw new ValidationError("This transaction type is not yet available for confirmation.");
  if (body.service_type !== "airtime" && body.service_type !== "data") throw new ValidationError("Choose airtime or data.");
  if (typeof body.network !== "string" || !NETWORKS.has(body.network)) throw new ValidationError("Choose a supported mobile network.");
  if (!Number.isSafeInteger(body.amount_minor) || Number(body.amount_minor) < 5000 || Number(body.amount_minor) > 50000000) {
    throw new ValidationError("The purchase amount is outside the permitted range.");
  }
  if (typeof body.recipient !== "string") throw new ValidationError("Enter a valid Nigerian mobile number.");
  let digits = body.recipient.trim().replace(/[\s().-]/g, "").replace(/^\+/, "");
  if (digits.startsWith("234")) digits = "0" + digits.slice(3);
  if (!/^0(?:70|80|81|90|91)\d{8}$/.test(digits)) throw new ValidationError("Enter a valid 11-digit Nigerian mobile number.");
  let productCode: string | undefined;
  if (body.service_type === "data") {
    if (typeof body.product_code !== "string" || !/^[A-Za-z0-9_-]{2,60}$/.test(body.product_code.trim())) {
      throw new ValidationError("Choose a valid data bundle.");
    }
    productCode = body.product_code.trim();
  } else if (body.product_code !== undefined && body.product_code !== null) {
    throw new ValidationError("Airtime purchases do not use a data bundle.");
  }
  if (!isValidTransactionPin(body.pin)) throw new ValidationError("Enter your six-digit transaction PIN.");
  return {
    serviceType: body.service_type as "airtime" | "data",
    network: body.network as "mtn" | "airtel" | "glo" | "9mobile",
    recipient: "+234" + digits.slice(1),
    recipientLocal: digits,
    amountMinor: Number(body.amount_minor),
    productCode,
    pin: body.pin,
  };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const input = parseIntent(await parseJsonRequest(request, 8 * 1024));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  if (input.serviceType === "data") {
    const bundles = await createVtpassAdapter().getDataBundles(input.network);
    const selected = bundles.find((item) => item.code === input.productCode);
    if (!selected || Math.round(selected.amountNaira * 100) !== input.amountMinor) {
      throw new ValidationError("That data bundle is no longer available at the displayed price. Refresh the bundle list.");
    }
  }

  const pepper = readPepper();
  if (pepper.length < 32) {
    return errorResponse("Transaction PIN security is not configured yet.", {
      status: 503, code: "TRANSACTION_PIN_NOT_CONFIGURED", requestId: context.requestId,
    });
  }

  const begun = await service.rpc("begin_transaction_pin_verification", { p_user_id: user.id });
  if (begun.error || !begun.data || typeof begun.data !== "object") {
    throw new Error("Transaction confirmation is temporarily unavailable.");
  }
  const credential = begun.data as Record<string, unknown>;
  if (credential.exists !== true) {
    return errorResponse("Create your transaction PIN in Account Security before making a purchase.", {
      status: 409, code: "TRANSACTION_PIN_SETUP_REQUIRED", requestId: context.requestId,
    });
  }
  if (credential.allowed !== true) {
    return errorResponse("Too many incorrect PIN attempts. Try again after 15 minutes.", {
      status: 423, code: "TRANSACTION_PIN_LOCKED", requestId: context.requestId,
    });
  }

  const salt = typeof credential.salt === "string" ? credential.salt : "";
  const expected = typeof credential.hash === "string" ? credential.hash : "";
  const iterations = Number(credential.iterations);
  const actual = await deriveTransactionPinHash(input.pin, salt, pepper, iterations);
  const matches = constantTimeHexEqual(actual, expected);
  const finished = await service.rpc("finish_transaction_pin_verification", {
    p_user_id: user.id, p_success: matches,
  });
  if (finished.error || !finished.data) throw new Error("Transaction confirmation is temporarily unavailable.");
  const outcome = finished.data as Record<string, unknown>;
  if (!matches || outcome.success !== true) {
    await service.from("transaction_pin_security_events").insert({
      user_id: user.id, event_type: "pin_verification_failed", request_id: context.requestId, metadata: {},
    });
    if (outcome.locked === true) {
      await service.from("transaction_pin_security_events").insert({
        user_id: user.id, event_type: "pin_locked", request_id: context.requestId, metadata: {},
      });
      return errorResponse("Too many incorrect PIN attempts. Try again after 15 minutes.", {
        status: 423, code: "TRANSACTION_PIN_LOCKED", requestId: context.requestId,
      });
    }
    return errorResponse("The transaction PIN is incorrect. Please try again.", {
      status: 401, code: "TRANSACTION_PIN_INCORRECT", requestId: context.requestId,
    });
  }

  const intentHash = await createVtuPurchaseIntentHash(user.id, input);
  const token = generateSecureToken(32);
  const tokenHash = await sha256Hex(token);
  const issued = await service.rpc("issue_transaction_spend_authorization", {
    p_user_id: user.id,
    p_token_hash: tokenHash,
    p_intent_type: "vtu_purchase",
    p_intent_hash: intentHash,
  });
  if (issued.error || !issued.data) throw new Error("Your purchase could not be authorised. Please try again.");
  const result = issued.data as Record<string, unknown>;

  return successResponse({
    authorization_token: token,
    expires_at: result.expires_at,
    authorization_id: result.authorization_id,
    intent_type: "vtu_purchase",
  }, "Your transaction is authorised for this purchase only.", { requestId: context.requestId });
}, { functionName: "authorize-transaction", allowedMethods: ["POST"] });

Deno.serve(handler);
