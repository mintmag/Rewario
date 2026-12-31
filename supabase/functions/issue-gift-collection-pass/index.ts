/**
 * Rewario — issue a short-lived collection code after a valid gift reveal.
 * The raw code is returned once to the recipient; only its HMAC hash is stored.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { hashGiftCredential } from "../_shared/gift-credentials.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "gift-collection-pass", limit: 8, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readPepper(): string {
  const value = Deno.env.get("GIFT_CREDENTIAL_HASH_PEPPER")?.trim() ?? "";
  if (new TextEncoder().encode(value).length < 32) throw new Error("Gift credential verification is not configured.");
  return value;
}

function generateCollectionCode(): string {
  const range = 100_000_000;
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % range);
  const sample = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(sample);
    if (sample[0] < limit) return String(sample[0] % range).padStart(8, "0");
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 2048);
  assertObject(body);
  if (Object.keys(body).some((key) => !["gift_reference","access_token"].includes(key))) {
    throw new ValidationError("The collection-code request contains unsupported fields.");
  }
  const giftReference = typeof body.gift_reference === "string" ? body.gift_reference.trim().toUpperCase() : "";
  const accessToken = typeof body.access_token === "string" ? body.access_token.trim() : "";
  if (!/^RW[A-Z0-9]{8,98}$/.test(giftReference) || !/^[A-Za-z0-9_-]{40,64}$/.test(accessToken)) {
    return badRequestResponse("A valid gift reveal session is required.", { requestId: context.requestId });
  }

  const service = createSupabaseServiceRoleClient();
  const store = createSupabaseRateLimitStore(service);
  await requireRateLimit({ policy: POLICY, identifier: getRequestIpIdentifier(request) + ":collection:" + giftReference, store });

  const giftResult = await service.from("digital_gifts")
    .select("id,status")
    .eq("gift_reference",giftReference)
    .maybeSingle();
  if (giftResult.error || !giftResult.data) return badRequestResponse("The gift collection details could not be verified.", { requestId: context.requestId });

  const code = generateCollectionCode();
  const passHash = await hashGiftCredential(giftResult.data.id,"collection",code,readPepper());
  const expiresAt = new Date(Date.now()+10*60*1000).toISOString();
  const result = await service.rpc("issue_digital_gift_collection_pass_atomic",{
    p_gift_id:giftResult.data.id,
    p_access_token_hash:await sha256Hex(accessToken),
    p_collection_pass_hash:passHash,
    p_expires_at:expiresAt,
  });
  if (result.error || !result.data) {
    const codeValue = (result.error as {code?:string}|null)?.code;
    if (codeValue === "42501") return badRequestResponse("Your reveal session has expired. Reveal the gift again to request a collection code.",{requestId:context.requestId});
    if (codeValue === "55000") return badRequestResponse("This product is not yet ready for collection. The merchant must confirm it first.",{requestId:context.requestId});
    throw new Error("The merchant collection code could not be issued.");
  }

  return successResponse({
    collection_code:code,
    expires_at:expiresAt,
    collection_order_id:(result.data as Record<string,unknown>).collection_order_id,
  },"Your one-time collection code is ready. Show it to the merchant in person; it expires in 10 minutes.",{
    requestId:context.requestId,cacheControl:"no-store",
  });
},{functionName:"issue-gift-collection-pass",allowedMethods:["POST"]});

Deno.serve(handler);
