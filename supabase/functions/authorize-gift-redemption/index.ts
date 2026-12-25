/**
 * Rewario — Public recipient redemption-secret authorization.
 * This verifies the separate redemption secret and creates a short-lived
 * redemption-scoped session. It does not debit value or create an order.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { parseGiftRedemptionAuthorizationInput } from "../_shared/gift-redemption.ts";
import { hashGiftCredential } from "../_shared/gift-credentials.ts";
import { constantTimeEqualHex, generateSecureUrlToken, sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { notFoundResponse, serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const IP_RATE_LIMIT: RateLimitPolicy = { name: "gift-redemption-ip", limit: 30, windowSeconds: 900 };
const REFERENCE_RATE_LIMIT: RateLimitPolicy = { name: "gift-redemption-reference", limit: 5, windowSeconds: 900 };
const GLOBAL_GIFT_RATE_LIMIT: RateLimitPolicy = { name: "gift-redemption-global-reference", limit: 20, windowSeconds: 900 };
const REDEMPTION_SESSION_SECONDS = 14 * 60;

interface GiftRedemptionRow {
  id: string;
  gift_reference: string;
  redemption_secret_hash: string;
  remaining_value_minor: string | number;
  currency_code: string;
  currency_exponent: number;
  expires_at: string | null;
}

function readHashPepper(): string {
  const value = Deno.env.get("GIFT_CREDENTIAL_HASH_PEPPER")?.trim() ?? "";
  if (new TextEncoder().encode(value).length < 32) {
    throw new Error("Gift credential verification is not configured.");
  }
  return value;
}

async function recordFailedAttempt(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  giftId: string,
): Promise<void> {
  try {
    await service.from("gift_access_attempts").insert({
      gift_id: giftId,
      attempt_type: "redemption_secret",
      attempt_result: "failed",
      failure_reason: "credential_mismatch",
      metadata: { session_scope: "redemption" },
    });
  } catch {
    // Never log or persist the submitted redemption secret.
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const input = parseGiftRedemptionAuthorizationInput(await parseJsonRequest(request, 2048));
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  const ipIdentifier = getRequestIpIdentifier(request);

  await requireRateLimit({ policy: IP_RATE_LIMIT, identifier: ipIdentifier, store: limiter });
  await requireRateLimit({
    policy: REFERENCE_RATE_LIMIT,
    identifier: ipIdentifier + ":gift:" + input.giftReference,
    store: limiter,
  });
  // This second bucket is keyed only by the gift reference, so rotating IPs
  // cannot multiply guesses against one credential. The stored key is hashed.
  await requireRateLimit({
    policy: GLOBAL_GIFT_RATE_LIMIT,
    identifier: "gift-reference:" + input.giftReference,
    store: limiter,
  });

  const result = await service.from("digital_gifts")
    .select("id,gift_reference,redemption_secret_hash,remaining_value_minor,currency_code,currency_exponent,expires_at")
    .eq("gift_reference", input.giftReference)
    .maybeSingle();

  if (result.error) throw new Error("The gift could not be verified for redemption.");
  if (!result.data) {
    return notFoundResponse("The gift reference or redemption secret is invalid, or the gift is unavailable.", { requestId: context.requestId });
  }

  const gift = result.data as GiftRedemptionRow;
  const candidateHash = await hashGiftCredential(gift.id, "redemption", input.redemptionSecret, readHashPepper());
  if (!constantTimeEqualHex(candidateHash, gift.redemption_secret_hash)) {
    await recordFailedAttempt(service, gift.id);
    return notFoundResponse("The gift reference or redemption secret is invalid, or the gift is unavailable.", { requestId: context.requestId });
  }

  const accessToken = generateSecureUrlToken(32);
  const accessTokenHash = await sha256Hex(accessToken);
  const expiresAt = new Date(Date.now() + REDEMPTION_SESSION_SECONDS * 1000).toISOString();
  const sessionResult = await service.rpc("create_gift_redemption_session", {
    p_gift_id: gift.id,
    p_access_token_hash: accessTokenHash,
    p_expires_at: expiresAt,
    p_recipient_user_id: null,
  });

  if (sessionResult.error) {
    const rpcError = sessionResult.error as { code?: string };
    if (rpcError.code === "P0001") {
      return notFoundResponse("The gift reference or redemption secret is invalid, or the gift is unavailable.", { requestId: context.requestId });
    }
    throw new Error("The redemption authorization session could not be recorded.");
  }
  if (!sessionResult.data) throw new Error("The redemption authorization session could not be recorded.");

  const session = sessionResult.data as Record<string, unknown>;
  if (typeof session.session_id !== "string" ||
      typeof session.session_expires_at !== "string" ||
      typeof session.gift_status !== "string" ||
      typeof session.remaining_value_minor !== "string" ||
      typeof session.currency_code !== "string" ||
      typeof session.currency_exponent !== "number") {
    return serviceUnavailableResponse("Redemption authorization could not be completed securely. Please try again.", { requestId: context.requestId });
  }

  return successResponse({
    access_token: accessToken,
    session_scope: "redemption",
    session_expires_at: session.session_expires_at,
    gift: {
      gift_reference: gift.gift_reference,
      remaining_value_minor: session.remaining_value_minor,
      currency_code: session.currency_code,
      currency_exponent: session.currency_exponent,
      status: session.gift_status,
    },
    redemption_ready: false,
    message: "Your separate redemption secret has been verified. No gift value has been deducted.",
  }, "Redemption access verified.", { requestId: context.requestId });
}, { functionName: "authorize-gift-redemption", allowedMethods: ["POST"] });

Deno.serve(handler);
