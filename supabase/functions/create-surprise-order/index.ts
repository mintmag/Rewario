/**
 * Rewario Surprises — Create card-only order draft.
 *
 * Authenticated, idempotent order intake only. Pricing, payment, printing,
 * packaging, delivery scheduling and recipient contact remain separate.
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
import { parseSurpriseCardOrderInput } from "../_shared/surprise-creation.ts";
import { resolveSurpriseDeliveryQuote } from "../_shared/surprise-delivery.ts";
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
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse, jsonResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = {
  name: "surprise-order-create",
  limit: 5,
  windowSeconds: 300,
};

interface CreatedOrder {
  id: string;
  order_reference: string;
  order_status: string;
  payment_status: string;
  order_type: string;
  currency_code: string;
  created_at: string;
  sender_user_id: string;
}

interface PublicOrder {
  order_id: string;
  order_reference: string;
  order_type: "card_only";
  order_status: string;
  payment_status: string;
  currency: "NGN";
  pricing_status: "not_yet_calculated";
  next_step: "pricing_required";
  created_at: string;
}

function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("Idempotency-Key")?.trim();
  if (!key || key.length < 16 || key.length > 200 ||
      !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new ValidationError("A valid Idempotency-Key header is required.");
  }
  return key;
}

function createOrderReference(keyHash: string): string {
  if (!/^[a-f0-9]{64}$/i.test(keyHash)) {
    throw new Error("A valid idempotency hash is required.");
  }
  return `RS${keyHash.slice(0, 30).toUpperCase()}`;
}

function toPublicOrder(order: CreatedOrder): PublicOrder {
  return {
    order_id: order.id,
    order_reference: order.order_reference,
    order_type: "card_only",
    order_status: order.order_status,
    payment_status: order.payment_status,
    currency: "NGN",
    pricing_status: "not_yet_calculated",
    next_step: "pricing_required",
    created_at: order.created_at,
  };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 32 * 1024);
  const input = parseSurpriseCardOrderInput(body);
  const idempotencyKey = requireIdempotencyKey(request);

  const serviceClient = createSupabaseServiceRoleClient();
  const rateLimitStore = createSupabaseRateLimitStore(serviceClient);
  const idempotencyStore = createSupabaseIdempotencyStore(serviceClient);

  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: rateLimitStore,
  });

  const decision = await beginIdempotentOperation<PublicOrder>({
    key: idempotencyKey,
    operation: "create-surprise-card-order",
    userId: user.id,
    requestBody: body,
    store: idempotencyStore,
  });

  if (decision.status === "replay") {
    return jsonResponse({
      success: true,
      message: "Your Rewario Surprises order draft was already created.",
      data: decision.responseBody,
      requestId: context.requestId,
    }, { status: decision.responseStatus, requestId: context.requestId });
  }

  const execution: IdempotencyExecution<unknown> = decision;
  const orderReference = createOrderReference(execution.keyHash);
  let orderMayHaveCommitted = false;

  try {
    const deliveryQuote = await resolveSurpriseDeliveryQuote(serviceClient, {
      countryCode: "NG",
      state: input.deliveryState,
      city: input.deliveryCity,
    });

    const existingResult = await serviceClient
      .from("surprise_orders")
      .select("id,order_reference,order_status,payment_status,order_type,currency_code,created_at,sender_user_id")
      .eq("order_reference", orderReference)
      .maybeSingle();

    if (existingResult.error) {
      throw new Error("Unable to verify the surprise order record.");
    }


    let selectedPrintOption: Record<string, unknown> | null = null;
    if (input.printOptionId) {
      const optionResult = await serviceClient.from("surprise_print_options")
        .select("id,option_code,option_name,description,print_method,finish_type,premium_option,available_from,available_until,specification:surprise_print_specifications!inner(id,specification_code,specification_name,card_width_mm,card_height_mm,card_orientation,paper_type,paper_weight_gsm,print_sides,finish_type,fold_type,size_tier,production_ready,is_active)")
        .eq("id", input.printOptionId)
        .eq("country_code", "NG")
        .eq("currency_code", "NGN")
        .eq("is_customer_selectable", true)
        .eq("is_temporarily_unavailable", false)
        .eq("is_active", true)
        .eq("specification.is_active", true)
        .maybeSingle();
      if (optionResult.error || !optionResult.data) {
        throw new ValidationError("That paper or finish is no longer available. Refresh the collection and choose another option.");
      }
      const option = optionResult.data as Record<string, unknown>;
      const availableFrom = option.available_from === null ? Number.NEGATIVE_INFINITY : Date.parse(String(option.available_from));
      const availableUntil = option.available_until === null ? Number.POSITIVE_INFINITY : Date.parse(String(option.available_until));
      if (!Number.isFinite(availableFrom) || !Number.isFinite(availableUntil) ||
          availableFrom > Date.now() || availableUntil <= Date.now()) {
        throw new ValidationError("That paper or finish is outside its current availability period. Choose another option.");
      }
      const relation = option.specification;
      const specificationValue = Array.isArray(relation) ? relation[0] : relation;
      if (!specificationValue || typeof specificationValue !== "object") {
        throw new ValidationError("The selected print specification is not ready. Choose another option.");
      }
      const specification = specificationValue as Record<string, unknown>;
      selectedPrintOption = {
        id: option.id,
        code: option.option_code,
        name: option.option_name,
        description: option.description,
        print_method: option.print_method,
        finish: option.finish_type,
        premium: option.premium_option === true,
        production_ready: specification.production_ready === true,
        selection_status: specification.production_ready === true ? "production_ready" : "preference_only",
        quote_required: true,
        size: {
          specification_code: specification.specification_code,
          specification_name: specification.specification_name,
          width_mm: specification.card_width_mm,
          height_mm: specification.card_height_mm,
          orientation: specification.card_orientation,
          paper_type: specification.paper_type,
          paper_weight_gsm: specification.paper_weight_gsm,
          print_sides: specification.print_sides,
          finish: specification.finish_type,
          fold_type: specification.fold_type,
          size_tier: specification.size_tier,
        },
      };
    }

    let order: CreatedOrder;
    if (existingResult.data) {
      order = existingResult.data as CreatedOrder;
      if (order.sender_user_id !== user.id ||
          order.order_type !== "card_only" ||
          order.currency_code.trim() !== "NGN") {
        throw new Error("The order reference is associated with inconsistent data.");
      }
      orderMayHaveCommitted = true;
    } else {
      const insertResult = await serviceClient
        .from("surprise_orders")
        .insert({
          order_reference: orderReference,
          sender_user_id: user.id,
          order_type: "card_only",
          order_status: "draft",
          payment_status: "unpaid",
          country_code: "NG",
          currency_code: "NGN",
          delivery_country_code: "NG",
          recipient_name: input.recipientName,
          recipient_phone: input.recipientPhone,
          recipient_email: input.recipientEmail ?? null,
          recipient_whatsapp: input.recipientWhatsapp ?? null,
          delivery_state: deliveryQuote.state_name,
          delivery_city: deliveryQuote.city_name,
          delivery_route_type: deliveryQuote.route_type,
          delivery_route_rule_id: deliveryQuote.route_rule_id,
          delivery_estimate_status: deliveryQuote.estimate_status,
          delivery_estimate_earliest_date: deliveryQuote.earliest_delivery_date,
          delivery_estimate_latest_date: deliveryQuote.latest_delivery_date,
          delivery_estimate_timezone: deliveryQuote.timezone,
          delivery_fee_quote_minor: deliveryQuote.delivery_fee_minor,
          delivery_fee_quote_currency: deliveryQuote.currency_code,
          delivery_policy_version: deliveryQuote.policy_version,
          delivery_policy_snapshot: deliveryQuote.policy_snapshot,
          delivery_area: input.deliveryArea ?? null,
          delivery_address: input.deliveryAddress,
          delivery_address_landmark: input.deliveryLandmark ?? null,
          delivery_instructions: input.deliveryInstructions ?? null,
          recipient_contact_preference: input.recipientContactPreference,
          recipient_contact_authorised: input.recipientContactAuthorised,
          preserve_surprise: input.preserveSurprise,
          reveal_sender_identity: input.revealSenderIdentity,
          includes_physical_card: true,
          card_design_id: input.cardDesignId ?? null,
          card_message: input.cardMessage,
          card_sender_display_name: input.cardSenderDisplayName ?? null,
          card_recipient_display_name: input.cardRecipientDisplayName ?? null,
          card_personalisation_snapshot: {
            sender_display_name: input.cardSenderDisplayName ?? null,
            recipient_display_name: input.cardRecipientDisplayName ?? null,
            print_option: selectedPrintOption,
          },
          pricing_snapshot: {
            status: "not_yet_calculated",
            pricing_rule_version: null,
            currency_code: "NGN",
            note: "Trusted pricing must run before payment can be requested.",
          },
          idempotency_key: execution.keyHash,
        })
        .select("id,order_reference,order_status,payment_status,order_type,currency_code,created_at,sender_user_id")
        .single();

      if (insertResult.error || !insertResult.data) {
        throw new Error("The Rewario Surprises order draft could not be created.");
      }
      order = insertResult.data as CreatedOrder;
      orderMayHaveCommitted = true;
    }

    const responseData = toPublicOrder(order);
    const audit = createAuditService(serviceClient);
    await audit.record({
      category: "order",
      action: "created",
      outcome: "success",
      actor: { type: "customer", id: user.id },
      resource: { type: "order", id: order.id, name: order.order_reference },
      description: "Customer created an unpaid Rewario Surprises card-only order draft.",
      request: {
        requestId: context.requestId,
        correlationId: context.requestId,
        method: request.method,
        path: new URL(request.url).pathname,
      },
      metadata: {
        order_type: "card_only",
        order_status: order.order_status,
        payment_status: order.payment_status,
        pricing_status: "not_yet_calculated",
        delivery_estimate_status: deliveryQuote.estimate_status,
        delivery_estimate_earliest_date: deliveryQuote.earliest_delivery_date,
        delivery_estimate_latest_date: deliveryQuote.latest_delivery_date,
        delivery_route_type: deliveryQuote.route_type,
        recipient_contact_preference: input.recipientContactPreference,
        recipient_contact_authorised: input.recipientContactAuthorised,
      },
    });

    await completeIdempotentOperation(execution, idempotencyStore, 201, responseData);
    return createdResponse(
      responseData,
      deliveryQuote.estimate_status === "estimated"
        ? "Your physical card order draft has been created. The delivery window is an estimate and will be confirmed after operational review; pricing and payment are not yet available."
        : "Your physical card order draft has been created. Delivery timing requires operational confirmation; pricing and payment are not yet available.",
      { requestId: context.requestId },
    );
  } catch (error) {
    if (!orderMayHaveCommitted) {
      try {
        const recovery = await serviceClient
          .from("surprise_orders")
          .select("id")
          .eq("order_reference", orderReference)
          .eq("sender_user_id", user.id)
          .maybeSingle();
        orderMayHaveCommitted = recovery.error ? true : Boolean(recovery.data);
      } catch {
        orderMayHaveCommitted = true;
      }
    }
    if (!orderMayHaveCommitted) {
      await failIdempotentOperation(execution, idempotencyStore).catch(() => undefined);
    }
    throw error;
  }
}, {
  functionName: "create-surprise-order",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
