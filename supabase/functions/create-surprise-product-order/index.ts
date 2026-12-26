/**
 * Rewario Surprises — product-inclusive order draft.
 *
 * The client sends product IDs and quantities only. Trusted server code
 * resolves the supplier offer, revalidates eligibility and reserves stock.
 * Full-order quoting, payment and supplier procurement remain separate gates.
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
import { parseSurpriseProductOrderInput } from "../_shared/surprise-product-order.ts";
import { resolveSurpriseDeliveryQuote } from "../_shared/surprise-delivery.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse, jsonResponse, serviceUnavailableResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = {
  name: "surprise-product-order-create",
  limit: 5,
  windowSeconds: 300,
};
const HOLD_SECONDS = 900;
const MAX_STOCK_AGE_MS = 24 * 60 * 60 * 1000;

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

interface OfferRow {
  id: string;
  product_id: string;
  supplier_id: string;
  variant_id: string | null;
  currency_code: string;
  offer_status: string;
  stock_status: string;
  available_quantity: number | null;
  recommended_retail_price_minor: number | string | null;
  minimum_order_quantity: number;
  last_stock_update_at: string | null;
  valid_from: string | null;
  valid_until: string | null;
}

interface SupplierRow {
  id: string;
  verification_status: string;
  supplier_status: string;
  agreement_status: string;
}

interface AvailabilityRow {
  id: string;
  product_id: string;
  offer_id: string | null;
  state_code: string;
  city_code: string;
  availability_status: string;
  delivery_supported: boolean;
  gift_order_supported: boolean;
  available_from: string | null;
  available_until: string | null;
}

interface ProductRow {
  id: string;
  product_name: string;
  product_type: string;
  requires_delivery: boolean;
  is_gift_eligible: boolean;
  is_marketplace_eligible: boolean;
  category: { is_active: boolean } | Array<{ is_active: boolean }>;
}

interface PublicOrder {
  order_id: string;
  order_reference: string;
  order_type: "product_only" | "product_plus_card";
  order_status: string;
  payment_status: string;
  currency: "NGN";
  item_count: number;
  product_subtotal_minor: number;
  pricing_status: "quote_required";
  reservation_expires_at: string;
  next_step: "final_quote_required";
  created_at: string;
}

function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("Idempotency-Key")?.trim();
  if (!key || key.length < 16 || key.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new ValidationError("A valid Idempotency-Key header is required.");
  }
  return key;
}

function createOrderReference(keyHash: string): string {
  if (!/^[a-f0-9]{64}$/i.test(keyHash)) throw new Error("A valid idempotency hash is required.");
  return `RS${keyHash.slice(0, 30).toUpperCase()}`;
}

function cleanLocation(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-NG");
}

function withinWindow(from: string | null, until: string | null, now: number): boolean {
  const start = from === null ? Number.NEGATIVE_INFINITY : Date.parse(from);
  const end = until === null ? Number.POSITIVE_INFINITY : Date.parse(until);
  return Number.isFinite(start) && Number.isFinite(end) && start <= now && end > now;
}

function toPublicOrder(order: CreatedOrder, summary: Record<string, unknown>, orderType: PublicOrder["order_type"]): PublicOrder {
  const itemCount = Number(summary.item_count);
  const productSubtotal = Number(summary.product_subtotal_minor);
  const expiry = typeof summary.reservation_expires_at === "string" ? summary.reservation_expires_at : "";
  if (!Number.isSafeInteger(itemCount) || itemCount < 1 ||
      !Number.isSafeInteger(productSubtotal) || productSubtotal < 0 ||
      !Number.isFinite(Date.parse(expiry))) {
    throw new Error("The product reservation response was incomplete.");
  }
  return {
    order_id: order.id,
    order_reference: order.order_reference,
    order_type: orderType,
    order_status: order.order_status,
    payment_status: order.payment_status,
    currency: "NGN",
    item_count: itemCount,
    product_subtotal_minor: productSubtotal,
    pricing_status: "quote_required",
    reservation_expires_at: expiry,
    next_step: "final_quote_required",
    created_at: order.created_at,
  };
}

async function resolveOffers(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  input: ReturnType<typeof parseSurpriseProductOrderInput>,
): Promise<Array<{ offer_id: string; quantity: number }>> {
  const countryResult = await service.from("countries").select("id").eq("country_code", "NG").eq("is_active", true).maybeSingle();
  if (countryResult.error || !countryResult.data) throw new ValidationError("Product delivery is not configured for Nigeria yet.");

  const stateResult = await service.from("states").select("id,state_name,state_code")
    .eq("country_id", countryResult.data.id).eq("is_active", true);
  if (stateResult.error) throw new Error("Unable to verify the delivery state.");
  const state = (stateResult.data ?? []).find((row) => cleanLocation(row.state_name) === cleanLocation(input.deliveryState));
  if (!state) throw new ValidationError("Choose an active Nigerian delivery state.");

  const cityResult = await service.from("cities").select("id,city_name,city_slug,state_id")
    .eq("state_id", state.id).eq("is_active", true);
  if (cityResult.error) throw new Error("Unable to verify the delivery city.");
  const city = (cityResult.data ?? []).find((row) =>
    cleanLocation(row.city_name) === cleanLocation(input.deliveryCity) ||
    cleanLocation(row.city_slug) === cleanLocation(input.deliveryCity)
  );
  if (!city) throw new ValidationError("Choose an active delivery city in the selected state.");

  const productIds = input.productLines.map((line) => line.productId);
  const productsResult = await service.from("marketplace_products")
    .select("id,product_name,product_type,requires_delivery,is_gift_eligible,is_marketplace_eligible,category:marketplace_categories!inner(is_active)")
    .in("id", productIds).eq("product_status", "published").eq("product_type", "physical")
    .eq("requires_delivery", true).eq("is_gift_eligible", true).eq("is_marketplace_eligible", true)
    .eq("category.is_active", true);
  if (productsResult.error) throw new Error("Unable to verify the selected products.");
  const products = (productsResult.data ?? []) as ProductRow[];
  if (products.length !== productIds.length) {
    throw new ValidationError("One or more selected products are no longer eligible for Rewario Surprises.");
  }

  const availabilityResult = await service.from("marketplace_product_availability")
    .select("id,product_id,offer_id,state_code,city_code,availability_status,delivery_supported,gift_order_supported,available_from,available_until")
    .in("product_id", productIds).eq("state_code", state.state_code).eq("city_code", city.city_slug)
    .eq("is_active", true).eq("delivery_supported", true).eq("gift_order_supported", true)
    .in("availability_status", ["available", "limited"]);
  if (availabilityResult.error) throw new Error("Unable to verify delivery availability.");
  const now = Date.now();
  const availability = (availabilityResult.data ?? []).filter((row) =>
    withinWindow(row.available_from, row.available_until, now)
  ) as AvailabilityRow[];
  if (!availability.length) throw new ValidationError("The selected products are not currently deliverable to this location.");

  const offersResult = await service.from("supplier_product_offers")
    .select("id,product_id,supplier_id,variant_id,currency_code,offer_status,stock_status,available_quantity,recommended_retail_price_minor,minimum_order_quantity,last_stock_update_at,valid_from,valid_until")
    .in("product_id", productIds).eq("currency_code", "NGN").eq("offer_status", "approved")
    .in("stock_status", ["in_stock", "low_stock"]).gt("available_quantity", 0)
    .gt("recommended_retail_price_minor", 0).order("recommended_retail_price_minor", { ascending: true }).limit(500);
  if (offersResult.error) throw new Error("Unable to verify current product offers.");
  const offers = (offersResult.data ?? []) as OfferRow[];
  if (!offers.length) throw new ValidationError("The selected products do not currently have approved offers.");

  const supplierIds = [...new Set(offers.map((offer) => offer.supplier_id))];
  const supplierResult = await service.from("suppliers")
    .select("id,verification_status,supplier_status,agreement_status")
    .in("id", supplierIds).eq("verification_status", "verified")
    .eq("supplier_status", "active").eq("agreement_status", "signed");
  if (supplierResult.error) throw new Error("Unable to verify fulfilment eligibility.");
  const suppliers = new Map<string, SupplierRow>((supplierResult.data ?? []).map((row) => [row.id, row as SupplierRow]));

  const stockResult = await service.rpc("get_surprise_offer_reservable_stock", {
    p_offer_ids: offers.map((offer) => offer.id),
  });
  if (stockResult.error) throw new Error("Unable to verify reservable product stock.");
  const stock = new Map<string, number>((stockResult.data ?? []).map((row: { offer_id: string; reservable_quantity: number | string }) =>
    [row.offer_id, Number(row.reservable_quantity)] as const
  ));

  const selected: Array<{ offer_id: string; quantity: number }> = [];
  for (const line of input.productLines) {
    const candidates = offers.filter((offer) => offer.product_id === line.productId)
      .filter((offer) => {
        const supplier = suppliers.get(offer.supplier_id);
        const price = Number(offer.recommended_retail_price_minor);
        const stockFreshAt = offer.last_stock_update_at ? Date.parse(offer.last_stock_update_at) : Number.NaN;
        const matchingLocation = availability.some((row) =>
          row.product_id === offer.product_id &&
          (row.offer_id === null || row.offer_id === offer.id) &&
          row.state_code === state.state_code && row.city_code === city.city_slug &&
          row.delivery_supported && row.gift_order_supported
        );
        return Boolean(supplier) &&
          Number.isSafeInteger(price) && price > 0 &&
          Number.isSafeInteger(stock.get(offer.id) ?? 0) && (stock.get(offer.id) ?? 0) >= line.quantity &&
          offer.minimum_order_quantity <= line.quantity &&
          stockFreshAt >= now - MAX_STOCK_AGE_MS && stockFreshAt <= now + 5 * 60 * 1000 &&
          withinWindow(offer.valid_from, offer.valid_until, now) &&
          matchingLocation;
      })
      .sort((a, b) => Number(a.recommended_retail_price_minor) - Number(b.recommended_retail_price_minor) || a.id.localeCompare(b.id));
    const best = candidates[0];
    if (!best) {
      throw new ValidationError("A selected product no longer has sufficient approved stock for this delivery location. Refresh the collection and try again.");
    }
    selected.push({ offer_id: best.id, quantity: line.quantity });
  }
  return selected;
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 32 * 1024);
  const input = parseSurpriseProductOrderInput(body);
  const idempotencyKey = requireIdempotencyKey(request);

  const serviceClient = createSupabaseServiceRoleClient();
  const rateLimitStore = createSupabaseRateLimitStore(serviceClient);
  const idempotencyStore = createSupabaseIdempotencyStore(serviceClient);

  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: rateLimitStore,
  });

  // Product ordering remains closed until quote/payment/procurement are released.
  if (Deno.env.get("REWARIO_SURPRISE_PRODUCT_ORDERS_ENABLED") !== "true") {
    return serviceUnavailableResponse(
      "Product-inclusive Surprises ordering is not available yet. No order or stock reservation was created.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  }

  const launchResult = await serviceClient.rpc("get_service_launch_status");
  const services = (launchResult.data as { services?: Array<{ service_code: string; public_state: string }> } | null)?.services ?? [];
  if (launchResult.error || services.find((service) => service.service_code === "rewario_surprises")?.public_state !== "enabled") {
    return serviceUnavailableResponse(
      "Rewario Surprises is not currently accepting orders. No order or stock reservation was created.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  }

  const decision = await beginIdempotentOperation<PublicOrder>({
    key: idempotencyKey,
    operation: "create-surprise-product-order",
    userId: user.id,
    requestBody: body,
    store: idempotencyStore,
  });

  if (decision.status === "replay") {
    return jsonResponse({
      success: true,
      message: "Your Rewario Surprises product order was already created.",
      data: decision.responseBody,
      requestId: context.requestId,
    }, { status: decision.responseStatus, requestId: context.requestId });
  }

  const execution: IdempotencyExecution<unknown> = decision;
  const orderReference = createOrderReference(execution.keyHash);
  let orderMayHaveCommitted = false;

  try {
    const deliveryQuote = await resolveSurpriseDeliveryQuote(serviceClient, {
      countryCode: "NG", state: input.deliveryState, city: input.deliveryCity,
    });
    const existingResult = await serviceClient.from("surprise_orders")
      .select("id,order_reference,order_status,payment_status,order_type,currency_code,created_at,sender_user_id")
      .eq("order_reference", orderReference).maybeSingle();
    if (existingResult.error) throw new Error("Unable to verify the surprise order record.");

    let selectedPrintOption: Record<string, unknown> | null = null;
    if (input.orderType === "product_plus_card" && input.printOptionId) {
      const optionResult = await serviceClient.from("surprise_print_options")
        .select("id,option_code,option_name,description,print_method,finish_type,premium_option,available_from,available_until,specification:surprise_print_specifications!inner(id,specification_code,specification_name,card_width_mm,card_height_mm,card_orientation,paper_type,paper_weight_gsm,print_sides,finish_type,fold_type,size_tier,production_ready,is_active)")
        .eq("id", input.printOptionId).eq("country_code", "NG").eq("currency_code", "NGN")
        .eq("is_customer_selectable", true).eq("is_temporarily_unavailable", false)
        .eq("is_active", true).eq("specification.is_active", true).eq("specification.production_ready", true)
        .maybeSingle();
      if (optionResult.error || !optionResult.data) throw new ValidationError("That paper or finish is no longer available.");
      const option = optionResult.data as Record<string, unknown>;
      if (!withinWindow(option.available_from as string | null, option.available_until as string | null, Date.now())) {
        throw new ValidationError("That paper or finish is outside its current availability period.");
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
    let resolvedItems: Array<{ offer_id: string; quantity: number }>;
    if (existingResult.data) {
      order = existingResult.data as CreatedOrder;
      if (order.sender_user_id !== user.id || order.order_type !== input.orderType ||
          order.currency_code.trim() !== "NGN" || order.order_status !== "draft" || order.payment_status !== "unpaid") {
        throw new Error("The order reference is associated with inconsistent data.");
      }
      orderMayHaveCommitted = true;
      const itemResult = await serviceClient.from("surprise_order_items")
        .select("product_id,supplier_offer_id,quantity").eq("order_id", order.id);
      if (itemResult.error) throw new Error("Unable to verify existing order items.");
      if ((itemResult.data ?? []).length) {
        const existingItems = itemResult.data as Array<{ product_id: string; supplier_offer_id: string; quantity: number }>;
        const normalized = existingItems.map((item) => ({ product_id: item.product_id, quantity: Number(item.quantity) })).sort((a, b) => a.product_id.localeCompare(b.product_id));
        const requested = input.productLines.map((item) => ({ product_id: item.productId, quantity: item.quantity })).sort((a, b) => a.product_id.localeCompare(b.product_id));
        if (JSON.stringify(normalized) !== JSON.stringify(requested)) {
          throw new ValidationError("This idempotency key is already attached to a different product selection.");
        }
        resolvedItems = existingItems.map((item) => ({ offer_id: item.supplier_offer_id, quantity: Number(item.quantity) }));
      } else {
        resolvedItems = await resolveOffers(serviceClient, input);
      }
    } else {
      resolvedItems = await resolveOffers(serviceClient, input);
      const insertResult = await serviceClient.from("surprise_orders").insert({
        order_reference: orderReference,
        sender_user_id: user.id,
        order_type: input.orderType,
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
        includes_physical_card: input.orderType === "product_plus_card",
        card_design_id: input.cardDesignId ?? null,
        card_message: input.cardMessage ?? null,
        card_sender_display_name: input.cardSenderDisplayName ?? null,
        card_recipient_display_name: input.cardRecipientDisplayName ?? null,
        card_personalisation_snapshot: input.orderType === "product_plus_card" ? {
          sender_display_name: input.cardSenderDisplayName ?? null,
          recipient_display_name: input.cardRecipientDisplayName ?? null,
          print_option: selectedPrintOption,
        } : {},
        pricing_snapshot: {
          status: "quote_required",
          pricing_rule_version: null,
          currency_code: "NGN",
          note: "Trusted full-order pricing must run before payment can be requested.",
        },
        idempotency_key: execution.keyHash,
      }).select("id,order_reference,order_status,payment_status,order_type,currency_code,created_at,sender_user_id").single();
      if (insertResult.error || !insertResult.data) throw new Error("The Rewario Surprises product order draft could not be created.");
      order = insertResult.data as CreatedOrder;
      orderMayHaveCommitted = true;
    }

    const reservationResult = await serviceClient.rpc("reserve_surprise_product_items", {
      p_order_id: order.id,
      p_sender_user_id: user.id,
      p_items: resolvedItems,
      p_hold_seconds: HOLD_SECONDS,
    });
    if (reservationResult.error || !reservationResult.data || typeof reservationResult.data !== "object") {
      throw new ValidationError("Product stock changed while preparing the order. Refresh the collection and try again.");
    }
    const responseData = toPublicOrder(order, reservationResult.data as Record<string, unknown>, input.orderType);
    const audit = createAuditService(serviceClient);
    await audit.record({
      category: "order",
      action: "created",
      outcome: "success",
      actor: { type: "customer", id: user.id },
      resource: { type: "order", id: order.id, name: order.order_reference },
      description: "Customer created an unpaid Rewario Surprises product order draft.",
      request: {
        requestId: context.requestId,
        correlationId: context.requestId,
        method: request.method,
        path: new URL(request.url).pathname,
      },
      metadata: {
        order_type: input.orderType,
        order_status: order.order_status,
        payment_status: order.payment_status,
        item_count: input.productLines.length,
        pricing_status: "quote_required",
        reservation_expires_in_seconds: HOLD_SECONDS,
      },
    });

    await completeIdempotentOperation(execution, idempotencyStore, 201, responseData);
    return createdResponse(
      responseData,
      "Your Rewario Surprises product order draft has been created. A trusted final quote is required before payment.",
      { requestId: context.requestId },
    );
  } catch (error) {
    if (!orderMayHaveCommitted) {
      try {
        const recovery = await serviceClient.from("surprise_orders").select("id")
          .eq("order_reference", orderReference).eq("sender_user_id", user.id).maybeSingle();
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
  functionName: "create-surprise-product-order",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
