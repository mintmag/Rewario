/**
 * Rewario — Create Gift Draft Edge Function.
 *
 * Creates an unfunded digital-gift draft only.
 * Payment creation/verification, gift-value issuance, credential delivery,
 * activation, rewards and notification delivery remain separate stages.
 * Recipient contact notifications require an explicit sender attestation.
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
import {
  parseJsonRequest,
  ValidationError,
} from "../_shared/validation.ts";
import {
  createdResponse,
  jsonResponse,
} from "../_shared/response.ts";

const GIFT_CREATE_RATE_LIMIT: RateLimitPolicy = {
  name: "gift-create",
  limit: 10,
  windowSeconds: 300,
};

interface CreatedGift {
  id: string;
  gift_reference: string;
  status: string;
  original_value_minor: string | number;
  currency_code: string;
  created_at: string;
  sender_user_id: string;
}

function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("Idempotency-Key")?.trim();

  if (
    !key ||
    key.length < 16 ||
    key.length > 200 ||
    !/^[A-Za-z0-9._:-]+$/.test(key)
  ) {
    throw new ValidationError(
      "A valid Idempotency-Key header is required.",
      [{
        path: "headers.Idempotency-Key",
        message: "Provide a unique key containing 16–200 safe characters.",
      }],
    );
  }

  return key;
}

function toPublicGift(gift: CreatedGift, amountDecimal: string) {
  return {
    gift_id: gift.id,
    gift_reference: gift.gift_reference,
    status: gift.status,
    amount: amountDecimal,
    currency: gift.currency_code.trim(),
    country: "NG",
    funding_status: "unfunded",
    value_available_for_redemption: false,
    next_step: "payment_required",
    created_at: gift.created_at,
  };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 32 * 1024);
  const input = parseGiftDraftInput(body);
  const idempotencyKey = requireIdempotencyKey(request);

  const serviceClient = createSupabaseServiceRoleClient();
  const rateLimitStore = createSupabaseRateLimitStore(serviceClient);
  const idempotencyStore = createSupabaseIdempotencyStore(serviceClient);

  await requireRateLimit({
    policy: GIFT_CREATE_RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: rateLimitStore,
  });

  const decision = await beginIdempotentOperation<ReturnType<typeof toPublicGift>>({
    key: idempotencyKey,
    operation: "create-gift-draft",
    userId: user.id,
    requestBody: body,
    store: idempotencyStore,
  });

  if (decision.status === "replay") {
    return jsonResponse({
      success: true,
      message: "Gift draft already created.",
      data: decision.responseBody,
      requestId: context.requestId,
    }, {
      status: decision.responseStatus,
      requestId: context.requestId,
    });
  }

  const execution: IdempotencyExecution<unknown> = decision;
  const giftReference = createGiftReference(execution.keyHash);
  let giftMayHaveCommitted = false;

  try {
    const [countryResult, currencyResult] = await Promise.all([
      serviceClient
        .from("countries")
        .select("id,currency_code")
        .eq("iso2", "NG")
        .eq("is_active", true)
        .maybeSingle(),
      serviceClient
        .from("currencies")
        .select("currency_code,minor_unit_exponent")
        .eq("currency_code", "NGN")
        .eq("is_active", true)
        .maybeSingle(),
    ]);

    if (countryResult.error || !countryResult.data) {
      throw new Error("The Nigeria country configuration is unavailable.");
    }

    if (currencyResult.error || !currencyResult.data) {
      throw new Error("The NGN currency configuration is unavailable.");
    }

    if (countryResult.data.currency_code?.trim() !== "NGN") {
      throw new Error("Nigeria's configured default currency is inconsistent.");
    }

    const countryId = countryResult.data.id as string;
    const currencyCode = currencyResult.data.currency_code as string;
    const currencyExponent = currencyResult.data.minor_unit_exponent as number;

    if (currencyCode.trim() !== "NGN" || currencyExponent !== 2) {
      throw new Error("The active NGN currency precision configuration is inconsistent.");
    }

    const existingResult = await serviceClient
      .from("digital_gifts")
      .select("id,gift_reference,status,original_value_minor,currency_code,created_at,sender_user_id,design_snapshot")
      .eq("gift_reference", giftReference)
      .maybeSingle();

    if (existingResult.error) {
      throw new Error("Unable to verify the gift creation record.");
    }

    let gift: CreatedGift;
    let catalogueCardSnapshot: Record<string, unknown> | null = null;

    if (existingResult.data) {
      gift = existingResult.data as CreatedGift;
      const previousSnapshot = (existingResult.data.design_snapshot ?? {}) as Record<string, unknown>;
      const previousCatalogue = previousSnapshot.catalogue_card_design;
      const previousCatalogueId = previousCatalogue && typeof previousCatalogue === "object"
        ? (previousCatalogue as Record<string, unknown>).id
        : null;
      if (previousCatalogueId !== (input.cardCatalogueDesignId ?? null)) {
        throw new ValidationError("The gift draft was already created with a different card selection.", [{
          path: "card_design_id",
          message: "Start a new gift draft to change the selected card.",
        }]);
      }

      if (
        gift.sender_user_id !== user.id ||
        String(gift.original_value_minor) !== input.amount.amountMinor.toString() ||
        gift.currency_code.trim() !== "NGN"
      ) {
        throw new Error("The gift reference is already associated with different data.");
      }

      giftMayHaveCommitted = true;
    } else {
      if (input.cardCatalogueDesignId) {
        const now = new Date().toISOString();
        const designResult = await serviceClient.from("gift_card_designs")
          .select("id,design_code,design_name,design_version,aspect_ratio,layout_config,theme_config,typography_config,decoration_config,preview_bucket,preview_storage_path,category:gift_design_categories!inner(is_active)")
          .eq("id", input.cardCatalogueDesignId)
          .contains("supported_contexts", ["digital_gift"])
          .eq("is_active", true)
          .eq("publication_status", "published")
          .eq("is_premium", false)
          .eq("category.is_active", true)
          .not("preview_bucket", "is", null)
          .not("preview_storage_path", "is", null)
          .or(`available_from.is.null,available_from.lte.${now}`)
          .or(`available_until.is.null,available_until.gt.${now}`)
          .maybeSingle();
        if (designResult.error || !designResult.data) {
          throw new ValidationError("That card design is no longer available.", [{
            path: "card_design_id",
            message: "Choose a currently published card from the Rewario collection.",
          }]);
        }
        const design = designResult.data as Record<string, unknown>;
        catalogueCardSnapshot = {
          id: design.id,
          code: design.design_code,
          name: design.design_name,
          version: design.design_version,
          aspect_ratio: design.aspect_ratio,
        preview_bucket: design.preview_bucket,
        preview_storage_path: design.preview_storage_path,
          layout_config: design.layout_config,
          theme_config: design.theme_config,
          typography_config: design.typography_config,
          decoration_config: design.decoration_config,
        };
      }

      // Consumer Digital Gifts always use the Rewario Signature envelope.
      // Corporate envelope personalisation is handled only by the separate
      // corporate-gifting workflow and cannot be requested through this endpoint.
      const envelopeSnapshot: Record<string, unknown> | null = null;
      const [revealPinHash, redemptionSecretHash] = await Promise.all([
        createUnissuedCredentialHash(),
        createUnissuedCredentialHash(),
      ]);

      const insertResult = await serviceClient
        .from("digital_gifts")
        .insert({
          sender_user_id: user.id,
          country_id: countryId,
          currency_code: currencyCode,
          currency_exponent: currencyExponent,
          gift_reference: giftReference,
          original_value_minor: input.amount.amountMinor.toString(),
          remaining_value_minor: "0",
          reveal_pin_hash: revealPinHash,
          redemption_secret_hash: redemptionSecretHash,
          sender_message: input.senderMessage ?? null,
          recipient_name: input.recipientName ?? null,
          recipient_email: input.recipientEmail ?? null,
          recipient_whatsapp_phone: input.recipientWhatsappPhone ?? null,
          recipient_sms_phone: input.recipientSmsPhone ?? null,
          sender_display_mode: input.senderDisplayMode,
          sender_display_name: input.senderDisplayName ?? null,
          company_name: input.companyName ?? null,
          company_logo_url: input.companyLogoUrl ?? null,
          scheduled_delivery_at: input.scheduledDeliveryAt ?? null,
          design_snapshot: {
            ...(envelopeSnapshot ? { digital_envelope: envelopeSnapshot } : {}),
            ...(input.cardDesign ? { card_design: input.cardDesign } : {}),
            ...(catalogueCardSnapshot ? { catalogue_card_design: catalogueCardSnapshot } : {}),
          },
          design_selected_at: envelopeSnapshot || input.cardDesign || catalogueCardSnapshot ? new Date().toISOString() : null,
          status: "draft",
        })
        .select("id,gift_reference,status,original_value_minor,currency_code,created_at,sender_user_id")
        .single();

      if (insertResult.error || !insertResult.data) {
        throw new Error("The gift draft could not be created.");
      }

      gift = insertResult.data as CreatedGift;
      giftMayHaveCommitted = true;
    }

    // Consent is opt-in and recorded separately for each supplied recipient
    // channel. A retry uses the same gift and the unique gift/channel key.
    const consentResult = await serviceClient.rpc("record_gift_notification_consent", {
      p_gift_id: gift.id,
      p_sender_user_id: user.id,
      p_attested: input.recipientNotificationConsent,
    });
    if (consentResult.error || !consentResult.data) {
      throw new Error("Recipient notification consent could not be recorded safely.");
    }

    // If this fails after insertion, keep the idempotency lease processing.
    // A retry can recover the same gift using its deterministic reference.
    const audit = createAuditService(serviceClient);
    await audit.record({
      category: "gift",
      action: "created",
      outcome: "success",
      actor: {
        type: "customer",
        id: user.id,
      },
      resource: {
        type: "gift",
        id: gift.id,
        name: gift.gift_reference,
      },
      description: "Customer created an unfunded digital gift draft.",
      request: {
        requestId: context.requestId,
        correlationId: context.requestId,
        method: request.method,
        path: new URL(request.url).pathname,
      },
      metadata: {
        country: "NG",
        currency: "NGN",
        amount_minor: input.amount.amountMinor.toString(),
        funding_status: "unfunded",
        gift_status: gift.status,
        recipient_notification_consent: input.recipientNotificationConsent,
        recipient_notification_channels_recorded:
          (consentResult.data as Record<string, unknown>).channels_recorded ?? 0,
      },
    });

    const responseData = toPublicGift(gift, input.amountDecimal);

    await completeIdempotentOperation(
      execution,
      idempotencyStore,
      201,
      responseData,
    );

    return createdResponse(
      responseData,
      "Your Rewario gift draft has been created. Payment is still required.",
      { requestId: context.requestId },
    );
  } catch (error) {
    if (!giftMayHaveCommitted) {
      // Resolve an uncertain network outcome before releasing the claim.
      try {
        const recovery = await serviceClient
          .from("digital_gifts")
          .select("id")
          .eq("gift_reference", giftReference)
          .eq("sender_user_id", user.id)
          .maybeSingle();

        // A confirmed absence releases the claim; a query error keeps the
        // claim processing so a later retry can safely reconcile the result.
        giftMayHaveCommitted = recovery.error
          ? true
          : Boolean(recovery.data);
      } catch {
        giftMayHaveCommitted = true;
      }
    }

    if (!giftMayHaveCommitted) {
      await failIdempotentOperation(execution, idempotencyStore)
        .catch(() => undefined);
    }

    throw error;
  }
}, {
  functionName: "create-gift",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
