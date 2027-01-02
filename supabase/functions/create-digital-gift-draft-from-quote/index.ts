/**
 * Rewario — Create a route-aware digital gift draft from a trusted quote.
 *
 * The quote is consumed in the same database transaction that creates the
 * gift and its immutable route snapshot. No payment, Credits debit, product
 * reservation, provider fulfilment or gift activation occurs here.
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
import {
  createGiftReference,
  createUnissuedCredentialHash,
  parseGiftDraftInput,
} from "../_shared/gift-creation.ts";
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
import { DIGITAL_CARD_CATEGORIES, getDigitalCardOccasionTitle } from "../_shared/digital-card-catalogue.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse, jsonResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "gift-create-from-quote", limit: 10, windowSeconds: 300 };

function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("Idempotency-Key")?.trim();
  if (!key || key.length < 16 || key.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new ValidationError("A valid Idempotency-Key header is required.");
  }
  return key;
}

function minorToDecimal(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") throw new ValidationError("The quote amount is invalid.");
  const minor = BigInt(String(value));
  if (minor <= 0n || minor > 9_223_372_036_854_775_807n) throw new ValidationError("The quote amount is outside the permitted range.");
  return `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`;
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const rawBody = await parseJsonRequest(request, 32 * 1024);
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ValidationError("Provide the gift details and a server quote reference.");
  }
  const body = rawBody as Record<string, unknown>;
  const quoteId = body.composition_quote_id;
  if (typeof quoteId !== "string" || !/^quote_[A-Za-z0-9_-]{16,80}$/.test(quoteId)) {
    throw new ValidationError("A valid digital gift quote reference is required.");
  }
  if (Object.prototype.hasOwnProperty.call(body, "amount")) {
    throw new ValidationError("The gift amount must come from the trusted server quote.");
  }
  const { composition_quote_id: _quoteId, ...giftFields } = body;
  const idempotencyKey = requireIdempotencyKey(request);
  const service = createSupabaseServiceRoleClient();
  const rateLimitStore = createSupabaseRateLimitStore(service);
  const idempotencyStore = createSupabaseIdempotencyStore(service);

  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: rateLimitStore,
  });

  const decision = await beginIdempotentOperation<Record<string, unknown>>({
    key: idempotencyKey,
    operation: "create-digital-gift-draft-from-quote",
    userId: user.id,
    requestBody: rawBody,
    store: idempotencyStore,
  });
  if (decision.status === "replay") {
    return jsonResponse({
      success: true,
      message: "Gift draft already created.",
      data: decision.responseBody,
      requestId: context.requestId,
    }, { status: decision.responseStatus, requestId: context.requestId });
  }

  const execution: IdempotencyExecution<unknown> = decision;
  const giftReference = createGiftReference(execution.keyHash);
  let giftMayHaveCommitted = false;

  try {
    const quoteResult = await service.from("digital_gift_composition_quotes")
      .select("user_id,route,composition,quote_snapshot,subtotal_minor,fees_minor,total_minor,currency_code,expires_at,consumed_at,gift_id")
      .eq("quote_id", quoteId)
      .maybeSingle();
    if (quoteResult.error || !quoteResult.data) throw new ValidationError("The digital gift quote could not be found.");
    const quote = quoteResult.data;
    if (quote.user_id !== user.id || quote.currency_code.trim() !== "NGN") {
      throw new ValidationError("This quote is not available to this sender.");
    }
    if (quote.consumed_at !== null) {
      const priorGift = quote.gift_id
        ? await service.from("digital_gifts").select("id")
          .eq("id", quote.gift_id).eq("sender_user_id", user.id)
          .eq("gift_reference", giftReference).maybeSingle()
        : { data: null, error: null };
      if (priorGift.error || !priorGift.data) {
        throw new ValidationError("This quote has already been used for another gift. Please request a new quote.");
      }
      // Permit the same idempotency key to recover the gift if the original
      // response was lost after the atomic quote-consume transaction committed.
    } else if (Date.parse(quote.expires_at) <= Date.now()) {
      throw new ValidationError("This quote has expired. Please review your gift and request a new quote.");
    }
    if (quote.route !== "rewario_credits" && quote.route !== "merchant_product") {
      throw new ValidationError("This digital gift route is not ready for draft creation.");
    }
    if (Number(quote.fees_minor) !== 0) {
      throw new ValidationError("This quote requires a fee-aware checkout configuration before a gift draft can be created.");
    }
    const amount = minorToDecimal(quote.total_minor);
    const input = parseGiftDraftInput({ ...giftFields, amount });

    let catalogueDesign: Record<string, unknown> | null = null;
    if (input.designId) {
      const designResult = await service.from("gift_card_designs")
        .select("id,design_code,design_name,design_version,supported_contexts,publication_status,is_active,available_from,available_until,layout_config,theme_config,typography_config,decoration_config")
        .eq("id", input.designId).maybeSingle();
      const design = designResult.data as Record<string, unknown> | null;
      const now = Date.now();
      const availableFrom = typeof design?.available_from === "string" ? Date.parse(design.available_from) : Number.NEGATIVE_INFINITY;
      const availableUntil = typeof design?.available_until === "string" ? Date.parse(design.available_until) : Number.POSITIVE_INFINITY;
      if (designResult.error || !design || design.is_active !== true ||
          design.publication_status !== "published" ||
          !Array.isArray(design.supported_contexts) || !design.supported_contexts.includes("digital_gift") ||
          !Number.isSafeInteger(design.design_version) || availableFrom > now || availableUntil <= now) {
        throw new ValidationError("That card design is no longer available. Choose another published Rewario design.");
      }
      const categoryCode = DIGITAL_CARD_CATEGORIES.find((code) =>
        typeof design.design_code === "string" && design.design_code.startsWith("rw-digital-" + code + "-")
      ) ?? "just-because";
      catalogueDesign = {
        id: design.id, code: design.design_code, name: design.design_name,
        version: design.design_version, category_code: categoryCode,
        occasion_title: getDigitalCardOccasionTitle(categoryCode),
        layout: design.layout_config, theme: design.theme_config,
        typography: design.typography_config, decoration: design.decoration_config,
      };
    }

    const [revealPinHash, redemptionSecretHash] = await Promise.all([
      createUnissuedCredentialHash(),
      createUnissuedCredentialHash(),
    ]);
    const designSnapshot = {
      ...(catalogueDesign ? { digital_card: catalogueDesign } : {}),
      ...(input.cardDesign ? { card_design: input.cardDesign } : {}),
      ...(input.cardDedication ? { card_dedication: input.cardDedication } : {}),
    };

    const created = await service.rpc("create_digital_gift_draft_from_quote", {
      p_quote_id: quoteId,
      p_sender_user_id: user.id,
      p_gift_reference: giftReference,
      p_reveal_pin_hash: revealPinHash,
      p_redemption_secret_hash: redemptionSecretHash,
      p_sender_message: input.senderMessage,
      p_recipient_name: input.recipientName ?? null,
      p_recipient_email: input.recipientEmail ?? null,
      p_recipient_whatsapp_phone: input.recipientWhatsappPhone ?? null,
      p_recipient_sms_phone: input.recipientSmsPhone ?? null,
      p_sender_display_mode: input.senderDisplayMode,
      p_sender_display_name: input.senderDisplayName ?? null,
      p_company_name: input.companyName ?? null,
      p_company_logo_url: input.companyLogoUrl ?? null,
      p_scheduled_delivery_at: input.scheduledDeliveryAt ?? null,
      p_design_id: input.designId ?? null,
      p_design_version: input.designId && catalogueDesign ? catalogueDesign.version : null,
      p_design_snapshot: designSnapshot,
      p_personalisation_snapshot: {},
    });
    if (created.error || !created.data || typeof created.data !== "object") {
      throw new Error("The quoted digital gift draft could not be created.");
    }
    const gift = created.data as Record<string, unknown>;
    giftMayHaveCommitted = true;

    const consentResult = await service.rpc("record_gift_notification_consent", {
      p_gift_id: gift.gift_id,
      p_sender_user_id: user.id,
      p_attested: input.recipientNotificationConsent,
    });
    if (consentResult.error || !consentResult.data) {
      throw new Error("Recipient notification consent could not be recorded safely.");
    }

    const responseData = {
      gift_id: gift.gift_id,
      gift_reference: gift.gift_reference,
      status: gift.status,
      currency: "NGN",
      amount,
      composition_route: quote.route,
      purchase_total_minor: String(gift.original_value_minor),
      credits_value_minor: quote.route === "rewario_credits" ? String(quote.subtotal_minor) : null,
      funding_status: "unfunded",
      value_available_for_redemption: false,
      next_step: "payment_required",
      created_at: gift.created_at,
    };

    const audit = createAuditService(service);
    await audit.record({
      category: "gift",
      action: "created",
      outcome: "success",
      actor: { type: "customer", id: user.id },
      resource: { type: "gift", id: String(gift.gift_id), name: String(gift.gift_reference) },
      description: "Customer created a route-aware unfunded digital gift draft from a trusted server quote.",
      request: { requestId: context.requestId, correlationId: context.requestId, method: request.method, path: new URL(request.url).pathname },
      metadata: {
        composition_route: quote.route,
        quote_id: quoteId,
        purchase_total_minor: String(gift.original_value_minor),
        credits_value_minor: quote.route === "rewario_credits" ? String(quote.subtotal_minor) : null,
        gift_status: gift.status,
        recipient_notification_consent: input.recipientNotificationConsent,
      },
    });

    await completeIdempotentOperation(execution, idempotencyStore, 201, responseData);
    return createdResponse(responseData, "Your Rewario gift draft has been created. Payment is still required.", { requestId: context.requestId });
  } catch (error) {
    if (!giftMayHaveCommitted) {
      try {
        const recovery = await service.from("digital_gifts").select("id")
          .eq("gift_reference", giftReference).eq("sender_user_id", user.id).maybeSingle();
        giftMayHaveCommitted = recovery.error ? true : Boolean(recovery.data);
      } catch {
        giftMayHaveCommitted = true;
      }
    }
    if (!giftMayHaveCommitted) await failIdempotentOperation(execution, idempotencyStore).catch(() => undefined);
    throw error;
  }
}, { functionName: "create-digital-gift-draft-from-quote", allowedMethods: ["POST"] });

Deno.serve(handler);
