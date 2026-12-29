import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getBearerToken } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { errorResponse, successResponse } from "../_shared/response.ts";
import {
  constantTimeHexEqual,
  deriveTransactionPinHash,
  hasRecentAuthentication,
  isValidTransactionPin,
  TRANSACTION_PIN_ITERATIONS,
} from "../_shared/transaction-pin.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "manage-transaction-pin", limit: 10, windowSeconds: 900 };

function readPepper(): string {
  try { return Deno.env.get("TRANSACTION_PIN_PEPPER")?.trim() ?? ""; } catch { return ""; }
}

function createSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes).map((value) => value.toString(16).padStart(2, "0")).join("");
}

function requireRecentAuthentication(request: Request): void {
  const token = getBearerToken(request);
  if (!hasRecentAuthentication(token)) {
    throw new ValidationError("Please sign in again before setting or changing your transaction PIN.");
  }
}

async function audit(service: ReturnType<typeof createSupabaseServiceRoleClient>, userId: string, eventType: string, requestId: string): Promise<void> {
  await service.from("transaction_pin_security_events").insert({
    user_id: userId,
    event_type: eventType,
    request_id: requestId,
    metadata: {},
  });
}

async function verifyExistingPin(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  userId: string,
  pin: string,
  pepper: string,
): Promise<{ ok: boolean; locked: boolean; credentialVersion: number | null }> {
  const begun = await service.rpc("begin_transaction_pin_verification", { p_user_id: userId });
  if (begun.error || !begun.data || typeof begun.data !== "object") {
    throw new Error("Transaction PIN verification is temporarily unavailable.");
  }
  const row = begun.data as Record<string, unknown>;
  if (row.exists !== true) return { ok: false, locked: false, credentialVersion: null };
  if (row.allowed !== true) return { ok: false, locked: true, credentialVersion: Number(row.credential_version) || null };
  const iterations = Number(row.iterations);
  const expected = typeof row.hash === "string" ? row.hash : "";
  const salt = typeof row.salt === "string" ? row.salt : "";
  let actual = "";
  try { actual = await deriveTransactionPinHash(pin, salt, pepper, iterations); } catch {
    throw new Error("Transaction PIN verification is temporarily unavailable.");
  }
  const matches = constantTimeHexEqual(actual, expected);
  const finished = await service.rpc("finish_transaction_pin_verification", {
    p_user_id: userId,
    p_success: matches,
  });
  if (finished.error) throw new Error("Transaction PIN verification is temporarily unavailable.");
  const outcome = finished.data as Record<string, unknown>;
  if (!matches) {
    await service.from("transaction_pin_security_events").insert({
      user_id: userId,
      event_type: "pin_verification_failed",
      metadata: {},
    });
    return { ok: false, locked: outcome?.locked === true, credentialVersion: Number(row.credential_version) || null };
  }
  return { ok: outcome?.success === true, locked: false, credentialVersion: Number(row.credential_version) || null };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();

  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const body = await parseJsonRequest(request, 2048);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("A valid transaction PIN request is required.");
  }
  const input = body as Record<string, unknown>;
  const action = input.action;
  if (!["status", "setup", "change"].includes(String(action))) {
    throw new ValidationError("Choose a valid transaction PIN action.");
  }

  if (action === "status") {
    if (Object.keys(input).some((key) => key !== "action")) {
      throw new ValidationError("The status request contains unsupported fields.");
    }
    const result = await service.from("transaction_pin_credentials")
      .select("credential_version,updated_at")
      .eq("user_id", user.id)
      .maybeSingle();
    if (result.error) throw new Error("Transaction PIN status could not be loaded.");
    return successResponse({
      configured: Boolean(result.data),
      credential_version: result.data?.credential_version ?? null,
      updated_at: result.data?.updated_at ?? null,
    }, "Transaction PIN status loaded.", { requestId: context.requestId });
  }

  requireRecentAuthentication(request);
  const pepper = readPepper();
  if (pepper.length < 32) {
    return errorResponse("Transaction PIN security is not configured yet.", {
      status: 503,
      code: "TRANSACTION_PIN_NOT_CONFIGURED",
      requestId: context.requestId,
    });
  }

  const newPin = input.new_pin;
  if (!isValidTransactionPin(newPin)) {
    throw new ValidationError("Choose a six-digit PIN that is not a simple repeated or sequential number.");
  }
  if (input.confirm_pin !== newPin) {
    throw new ValidationError("The PIN entries do not match.");
  }

  if (action === "setup") {
    if (Object.keys(input).some((key) => !["action", "new_pin", "confirm_pin"].includes(key))) {
      throw new ValidationError("The setup request contains unsupported fields.");
    }
    const salt = createSalt();
    const hash = await deriveTransactionPinHash(newPin, salt, pepper);
    const saved = await service.rpc("save_transaction_pin", {
      p_user_id: user.id,
      p_pin_salt: salt,
      p_pin_hash: hash,
      p_hash_iterations: TRANSACTION_PIN_ITERATIONS,
      p_expected_version: null,
    });
    if (saved.error) throw new Error("Your transaction PIN could not be saved.");
    const result = saved.data as Record<string, unknown>;
    if (result?.saved !== true) {
      return errorResponse("A transaction PIN is already configured. Use the change PIN option instead.", {
        status: 409,
        code: "TRANSACTION_PIN_ALREADY_CONFIGURED",
        requestId: context.requestId,
      });
    }
    return successResponse({ configured: true }, "Your transaction PIN has been created.", { requestId: context.requestId });
  }

  if (Object.keys(input).some((key) => !["action", "current_pin", "new_pin", "confirm_pin"].includes(key))) {
    throw new ValidationError("The change request contains unsupported fields.");
  }
  if (!isValidTransactionPin(input.current_pin)) {
    throw new ValidationError("Enter your current six-digit transaction PIN.");
  }
  const verified = await verifyExistingPin(service, user.id, input.current_pin, pepper);
  if (!verified.ok) {
    await audit(service, user.id, "pin_change_rejected", context.requestId);
    if (verified.locked) {
      await audit(service, user.id, "pin_locked", context.requestId);
      return errorResponse("Too many incorrect PIN attempts. Try again after 15 minutes.", {
        status: 423,
        code: "TRANSACTION_PIN_LOCKED",
        requestId: context.requestId,
      });
    }
    return errorResponse("The current transaction PIN is incorrect.", {
      status: 401,
      code: "TRANSACTION_PIN_INCORRECT",
      requestId: context.requestId,
    });
  }

  if (!verified.credentialVersion) throw new Error("Your transaction PIN could not be changed.");
  const salt = createSalt();
  const hash = await deriveTransactionPinHash(newPin, salt, pepper);
  const saved = await service.rpc("save_transaction_pin", {
    p_user_id: user.id,
    p_pin_salt: salt,
    p_pin_hash: hash,
    p_hash_iterations: TRANSACTION_PIN_ITERATIONS,
    p_expected_version: verified.credentialVersion,
  });
  if (saved.error) throw new Error("Your transaction PIN could not be changed.");
  const result = saved.data as Record<string, unknown>;
  if (result?.saved !== true) {
    return errorResponse("Your transaction PIN changed elsewhere. Refresh and try again.", {
      status: 409,
      code: "TRANSACTION_PIN_VERSION_CONFLICT",
      requestId: context.requestId,
    });
  }

  return successResponse({ configured: true }, "Your transaction PIN has been changed.", { requestId: context.requestId });
}, { functionName: "manage-transaction-pin", allowedMethods: ["POST"] });

Deno.serve(handler);
