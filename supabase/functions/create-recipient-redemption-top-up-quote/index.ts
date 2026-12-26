/**
 * Creates a recipient-only shortfall quote for a live merchant listing.
 * No order is reserved and no payment is initiated by this endpoint.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, errorResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const IP_LIMIT: RateLimitPolicy = { name: "recipient-top-up-quote-ip", limit: 20, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 2048) as Record<string, unknown>;
  const allowed = new Set(["gift_reference", "access_token", "listing_id", "idempotency_key"]);
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValidationError("The quote request contains unsupported fields.");
  }
  const giftReference = typeof body.gift_reference === "string" ? body.gift_reference.trim().toUpperCase() : "";
  const accessToken = typeof body.access_token === "string" ? body.access_token.trim() : "";
  const listingId = typeof body.listing_id === "string" ? body.listing_id.trim() : "";
  const idempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
  if (!/^RW[A-Z0-9]{8,98}$/.test(giftReference) ||
      !/^[A-Za-z0-9_-]{40,64}$/.test(accessToken) ||
      !/^[0-9a-f-]{36}$/i.test(listingId) ||
      !/^[A-Za-z0-9:_-]{16,200}$/.test(idempotencyKey)) {
    throw new ValidationError("Provide a valid gift session, listing and quote request identifier.");
  }

  const service = createSupabaseServiceRoleClient();
  const user = await requireAuthenticatedUser(request, service);
  if (!user.email || !user.email_confirmed_at) {
    return errorResponse("Verify your Rewario account email before requesting or approving an additional payment.", {
      status: 403,
      code: "RECIPIENT_EMAIL_VERIFICATION_REQUIRED",
      requestId: context.requestId,
    });
  }
  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({ policy: IP_LIMIT, identifier: getRequestIpIdentifier(request) + ":user:" + user.id, store: limiter });

  const giftResult = await service.from("digital_gifts")
    .select("id,status,currency_code,expires_at,gift_choice_mode,selected_redemption_snapshot")
    .eq("gift_reference", giftReference).maybeSingle();
  if (giftResult.error) throw new Error("The gift could not be checked.");
  if (!giftResult.data) return notFoundResponse("The gift or redemption session is unavailable.", { requestId: context.requestId });
  const gift = giftResult.data as Record<string, any>;

  const tokenHash = await sha256Hex(accessToken);
  const sessionResult = await service.from("gift_access_sessions")
    .select("id,recipient_user_id")
    .eq("gift_id", gift.id).eq("access_token_hash", tokenHash)
    .eq("session_scope", "redemption").eq("session_status", "active")
    .gt("expires_at", new Date().toISOString())
    .or("recipient_user_id.is.null,recipient_user_id.eq." + user.id)
    .maybeSingle();
  if (sessionResult.error || !sessionResult.data) {
    return notFoundResponse("The gift or redemption session is unavailable.", { requestId: context.requestId });
  }

  const listingResult = await service.from("marketplace_merchant_product_listings")
    .select("id,product_id,variant_id,retail_price_minor,currency_code,valid_until,product:marketplace_products!inner(product_name,product_status,is_gift_eligible),store:marketplace_merchant_stores!inner(id,store_name,store_status,merchant:marketplace_merchants!inner(id,public_display_name,merchant_status,verification_status,agreement_status))")
    .eq("id", listingId).eq("listing_status", "published").eq("availability_status", "available")
    .eq("gift_order_supported", true).gt("retail_price_minor", 0).eq("currency_code", gift.currency_code)
    .eq("product.product_status", "published").eq("product.is_gift_eligible", true)
    .eq("store.store_status", "active").eq("store.merchant.merchant_status", "active")
    .eq("store.merchant.verification_status", "verified").eq("store.merchant.agreement_status", "signed")
    .gte("price_checked_at", new Date(Date.now() - 86400000).toISOString())
    .gte("availability_checked_at", new Date(Date.now() - 86400000).toISOString())
    .or("valid_until.is.null,valid_until.gt." + new Date().toISOString()).maybeSingle();
  if (listingResult.error || !listingResult.data) {
    return conflictResponse("That product listing is no longer eligible or its price and availability need to be refreshed.", { requestId: context.requestId });
  }

  const listing = listingResult.data as any;
  const store = Array.isArray(listing.store) ? listing.store[0] : listing.store;
  const merchant = Array.isArray(store?.merchant) ? store.merchant[0] : store?.merchant;
  const product = Array.isArray(listing.product) ? listing.product[0] : listing.product;
  const senderSnapshot = (gift.selected_redemption_snapshot ?? {}) as Record<string, any>;
  if (gift.gift_choice_mode === "restricted" && (
      senderSnapshot.type !== "merchant_product" ||
      senderSnapshot.product_id !== listing.product_id ||
      (senderSnapshot.variant_id ?? null) !== (listing.variant_id ?? null) ||
      senderSnapshot.merchant_id !== merchant?.id ||
      String(senderSnapshot.retail_price_minor) !== String(listing.retail_price_minor))) {
    return conflictResponse("This gift is locked to the sender-approved product, variant, merchant and committed price.", { requestId: context.requestId });
  }

  const price = BigInt(String(listing.retail_price_minor));
  if (price <= 0n || price > 9223372036854775807n) throw new ValidationError("The product price is invalid.");
  const snapshot = {
    type: "merchant_product",
    listing_id: listing.id,
    product_id: listing.product_id,
    variant_id: listing.variant_id ?? null,
    product_name: product?.product_name ?? "Merchant product",
    store_id: store?.id,
    store_name: store?.store_name,
    merchant_id: merchant?.id,
    merchant_name: merchant?.public_display_name,
    retail_price_minor: price.toString(),
    currency_code: listing.currency_code,
  };
  const quote = await service.rpc("create_recipient_redemption_top_up_quote", {
    p_gift_id: gift.id,
    p_access_token_hash: tokenHash,
    p_recipient_user_id: user.id,
    p_idempotency_key: idempotencyKey,
    p_item_price_minor: price.toString(),
    p_item_snapshot: snapshot,
    p_expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  if (quote.error || !quote.data) {
    const message = quote.error?.message ?? "";
    if (message.includes("not required") || message.includes("unavailable")) {
      return conflictResponse("The gift balance or quote has changed. Refresh the gift and try again.", { requestId: context.requestId });
    }
    throw new Error("The recipient shortfall quote could not be created.");
  }
  return successResponse({
    ...quote.data,
    item: { name: snapshot.product_name, merchant: snapshot.merchant_name, store: snapshot.store_name },
    message: "This is an exact, time-limited quote only. No redemption is reserved and no payment has been taken. Checkout is not enabled.",
  }, "Recipient shortfall quote created.", { requestId: context.requestId });
}, { functionName: "create-recipient-redemption-top-up-quote", allowedMethods: ["POST"] });

Deno.serve(handler);
