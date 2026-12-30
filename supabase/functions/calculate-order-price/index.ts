import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { assertAllowedKeys, assertObject, parseJsonRequest, requiredString, ValidationError } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";
import { calculateSurpriseCardPrice, SURPRISE_PRICE_COMPONENTS, type TrustedSurprisePriceComponent } from "../_shared/surprise-pricing.ts";

const POLICY = { name: "surprise-card-price-preview", limit: 10, windowSeconds: 300 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const componentCodes = new Set<string>(SURPRISE_PRICE_COMPONENTS);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 8 * 1024);
  assertObject(body);
  assertAllowedKeys(body, ["order_id"]);
  const orderId = requiredString(body, "order_id", { minLength: 36, maxLength: 36 });
  if (!UUID.test(orderId)) throw new ValidationError("Choose a valid physical card order.");

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: POLICY, identifier: getUserRateLimitIdentifier(user.id), store: createSupabaseRateLimitStore(service) });

  const { data: order, error: orderError } = await service.from("surprise_orders")
    .select("id,order_reference,sender_user_id,order_type,order_status,payment_status,currency_code,delivery_state,delivery_city,card_personalisation_snapshot")
    .eq("id", orderId).eq("sender_user_id", user.id).maybeSingle();
  if (orderError || !order) throw Object.assign(new Error("We could not find that order in your account."), { status: 404, code: "SURPRISE_ORDER_NOT_FOUND" });
  if (!["card_only", "product_plus_card"].includes(order.order_type) || order.order_status !== "draft" || order.payment_status !== "unpaid" || order.currency_code !== "NGN") {
    throw new ValidationError("A price can only be requested for an unpaid physical Surprise order.");
  }

  let requiredPrintRuleCode: string | null = null;
  const personalisation = order.card_personalisation_snapshot && typeof order.card_personalisation_snapshot === "object"
    ? order.card_personalisation_snapshot as Record<string, unknown>
    : {};
  const selectedPrint = personalisation.print_option && typeof personalisation.print_option === "object"
    ? personalisation.print_option as Record<string, unknown>
    : null;
  if (selectedPrint) {
    const optionId = typeof selectedPrint.id === "string" ? selectedPrint.id : "";
    if (!UUID.test(optionId)) throw new ValidationError("The selected print option is invalid. Please contact Rewario Support.");
    const optionResult = await service.from("surprise_print_options")
      .select("id,option_code,available_from,available_until,specification:surprise_print_specifications!inner(is_active,production_ready)")
      .eq("id", optionId)
      .eq("country_code", "NG")
      .eq("currency_code", "NGN")
      .eq("is_active", true)
      .eq("is_customer_selectable", true)
      .eq("is_temporarily_unavailable", false)
      .eq("specification.is_active", true)
      .eq("specification.production_ready", true)
      .maybeSingle();
    if (optionResult.error || !optionResult.data) {
      throw Object.assign(new Error("The selected paper or finish is no longer available. Refresh your card selection before requesting a quote."), { status: 409, code: "SURPRISE_PRINT_OPTION_UNAVAILABLE" });
    }
    const option = optionResult.data;
    const from = option.available_from ? Date.parse(option.available_from) : Number.NEGATIVE_INFINITY;
    const until = option.available_until ? Date.parse(option.available_until) : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(from) || !Number.isFinite(until) || from > Date.now() || until <= Date.now()) {
      throw Object.assign(new Error("The selected paper or finish is outside its availability period. Refresh your card selection."), { status: 409, code: "SURPRISE_PRINT_OPTION_UNAVAILABLE" });
    }
    if (typeof option.option_code !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,64}$/.test(option.option_code)) {
      throw Object.assign(new Error("The selected print option is not configured for pricing."), { status: 503, code: "SURPRISE_PRINT_OPTION_PRICE_NOT_CONFIGURED" });
    }
    requiredPrintRuleCode = "SURPRISE_PRINT_" + option.option_code.toUpperCase();
  }

  const { data: categoryRows, error: categoryError } = await service.from("pricing_categories")
    .select("id,category_code,category_name").eq("service_type", "physical_surprises")
    .eq("is_active", true).order("created_at").limit(20);
  if (categoryError || !categoryRows?.length) throw Object.assign(new Error("The price for this card order is not available yet."), { status: 503, code: "SURPRISE_PRICING_NOT_CONFIGURED" });
  const category = categoryRows[0];

  let stateCode: string | null = null;
  let stateId: string | null = null;
  let cityCode: string | null = null;
  const { data: country } = await service.from("countries").select("id")
    .eq("iso2", "NG").eq("is_active", true).maybeSingle();
  if (country && order.delivery_state) {
    const { data: state } = await service.from("states").select("id,code")
      .eq("country_id", country.id).eq("name", order.delivery_state).eq("is_active", true).maybeSingle();
    if (state) {
      stateCode = state.code;
      stateId = state.id;
      if (order.delivery_city) {
        const { data: city } = await service.from("cities").select("slug")
          .eq("state_id", state.id).eq("name", order.delivery_city).eq("is_active", true).maybeSingle();
        cityCode = city?.slug || null;
      }
    }
  }

  const now = new Date();
  const { data: ruleRows, error: rulesError } = await service.from("pricing_rules")
    .select("id,rule_code,rule_name,category_id,country_code,state_code,city_code,currency_code,pricing_method,priority,valid_from,valid_until,updated_at")
    .eq("category_id", category.id).eq("country_code", "NG")
    .eq("currency_code", "NGN").eq("is_active", true).limit(200);
  if (rulesError) throw new Error("The card price could not be calculated.");

  const matchingRules = (ruleRows || []).filter((rule) => {
    const from = rule.valid_from ? Date.parse(rule.valid_from) : Number.NEGATIVE_INFINITY;
    const until = rule.valid_until ? Date.parse(rule.valid_until) : Number.POSITIVE_INFINITY;
    if (from > now.getTime() || until <= now.getTime()) return false;
    if (rule.state_code && rule.state_code !== stateCode) return false;
    if (rule.city_code && rule.city_code !== cityCode) return false;
    if (requiredPrintRuleCode && rule.rule_code !== requiredPrintRuleCode) return false;
    return true;
  }).sort((a, b) => {
    const specificity = (rule: Record<string, unknown>) => rule.city_code ? 3 : rule.state_code ? 2 : 1;
    return specificity(b) - specificity(a) || Number(a.priority) - Number(b.priority) ||
      Date.parse(String(b.updated_at)) - Date.parse(String(a.updated_at));
  });
  const rule = matchingRules[0];
  if (!rule && requiredPrintRuleCode) {
    throw Object.assign(new Error("Pricing for this paper and finish is being prepared. Please choose another available finish or try again later."), { status: 503, code: "SURPRISE_PRINT_OPTION_PRICE_NOT_CONFIGURED" });
  }
  if (!rule || !["fixed","per_unit"].includes(rule.pricing_method)) {
    throw Object.assign(new Error("The price for delivery to this location is not available yet."), { status: 503, code: "SURPRISE_LOCATION_PRICE_NOT_CONFIGURED" });
  }

  const { data: ruleComponents, error: ruleComponentError } = await service.from("pricing_rule_components")
    .select("id,component_id,amount_minor,calculation_order,is_active")
    .eq("pricing_rule_id", rule.id).eq("is_active", true)
    .order("calculation_order", { ascending: true }).limit(100);
  if (ruleComponentError || !ruleComponents?.length) throw Object.assign(new Error("The price for this card order is not available yet."), { status: 503, code: "SURPRISE_PRICE_COMPONENTS_MISSING" });

  const componentIds = ruleComponents.map((item) => item.component_id);
  const { data: componentRows, error: componentError } = await service.from("pricing_components")
    .select("id,component_code,component_name,calculation_method,is_customer_visible,is_active")
    .in("id", componentIds).eq("is_active", true).limit(100);
  if (componentError) throw new Error("The card price could not be calculated.");
  const componentById = new Map((componentRows || []).map((item) => [item.id, item]));
  const trustedComponents: TrustedSurprisePriceComponent[] = [];
  const visibleComponentIds = new Set<string>();
  const seenCodes = new Set<string>();
  for (const item of ruleComponents) {
    const component = componentById.get(item.component_id);
    if (!component || !componentCodes.has(component.component_code)) continue;
    if (!["fixed","per_unit"].includes(component.calculation_method)) {
      throw Object.assign(new Error("The configured card price needs review before it can be quoted."), { status: 503, code: "UNSUPPORTED_SURPRISE_PRICING_METHOD" });
    }
    if (seenCodes.has(component.component_code)) {
      throw Object.assign(new Error("The configured card price needs review before it can be quoted."), { status: 503, code: "DUPLICATE_SURPRISE_PRICE_COMPONENT" });
    }
    seenCodes.add(component.component_code);
    if (component.is_customer_visible) visibleComponentIds.add(component.id);
    trustedComponents.push({
      code: component.component_code,
      label: component.component_name,
      amountMinor: String(item.amount_minor),
      pricingRuleId: rule.id,
      pricingRuleCode: rule.rule_code,
      componentId: component.id,
    });
  }
  for (const code of SURPRISE_PRICE_COMPONENTS) {
    if (!seenCodes.has(code)) throw Object.assign(new Error("The price for this card order is not available yet."), { status: 503, code: "SURPRISE_PRICE_COMPONENTS_INCOMPLETE" });
  }

  const productItems: Array<{ productId: string; listingId: string; name: string; merchantName: string; quantity: number; unitPriceMinor: string; lineTotalMinor: string }> = [];
  let productSubtotal = 0n;
  const orderItemsResult = await service.from("surprise_order_items")
    .select("id,product_id,merchant_listing_id,quantity,unit_price_minor,line_total_minor")
    .eq("order_id", order.id)
    .order("created_at", { ascending: true });
  if (orderItemsResult.error) throw new Error("The selected Surprise items could not be checked.");
  const orderItems = orderItemsResult.data ?? [];

  if (order.order_type === "product_plus_card") {
    if (!orderItems.length || orderItems.some((item: any) => !item.merchant_listing_id)) {
      throw Object.assign(new Error("The attached merchant product details are incomplete. Please update your Surprise draft."), { status: 409, code: "SURPRISE_PRODUCT_LINES_INCOMPLETE" });
    }
    const listingIds = [...new Set(orderItems.map((item: any) => item.merchant_listing_id as string))];
    const productIds = [...new Set(orderItems.map((item: any) => item.product_id as string))];
    const listingResult = await service.from("marketplace_merchant_product_listings")
      .select("id,product_id,store_id,retail_price_minor,currency_code,availability_status,fulfilment_modes,gift_order_supported,listing_status,price_checked_at,availability_checked_at,valid_until")
      .in("id", listingIds);
    if (listingResult.error) throw new Error("Merchant product prices could not be verified.");
    const listings = listingResult.data ?? [];
    const storeIds = [...new Set(listings.map((item: any) => item.store_id as string))];
    const [storeResult, productResult] = await Promise.all([
      service.from("marketplace_merchant_stores").select("id,merchant_id,store_status,city_id").in("id", storeIds),
      service.from("marketplace_products").select("id,product_name,product_status,is_gift_eligible,product_type").in("id", productIds),
    ]);
    if (storeResult.error || productResult.error) throw new Error("Merchant product eligibility could not be verified.");
    const stores = storeResult.data ?? [];
    const partnerCityIds = [...new Set(stores.map((item: any) => item.city_id as string))];
    const partnerCitiesResult = partnerCityIds.length
      ? await service.from("cities").select("id,state_id").in("id", partnerCityIds)
      : { data: [], error: null };
    if (partnerCitiesResult.error) throw new Error("Partner store location could not be verified.");
    const partnerCityById = new Map((partnerCitiesResult.data ?? []).map((item: any) => [item.id, item]));
    const merchantIds = [...new Set(stores.map((item: any) => item.merchant_id as string))];
    const merchantResult = merchantIds.length
      ? await service.from("marketplace_merchants").select("id,public_display_name,merchant_status,verification_status,agreement_status").in("id", merchantIds)
      : { data: [], error: null };
    if (merchantResult.error) throw new Error("Merchant approval could not be verified.");
    const listingById = new Map(listings.map((item: any) => [item.id, item]));
    const storeById = new Map(stores.map((item: any) => [item.id, item]));
    const productById = new Map((productResult.data ?? []).map((item: any) => [item.id, item]));
    const merchantById = new Map((merchantResult.data ?? []).map((item: any) => [item.id, item]));
    const freshnessCutoff = Date.now() - 24 * 60 * 60 * 1000;

    for (const item of orderItems) {
      const listing: any = listingById.get(item.merchant_listing_id);
      const store: any = listing ? storeById.get(listing.store_id) : null;
      const partnerCity: any = store ? partnerCityById.get(store.city_id) : null;
      const product: any = productById.get(item.product_id);
      const merchant: any = store ? merchantById.get(store.merchant_id) : null;
      const priceChecked = listing?.price_checked_at ? Date.parse(listing.price_checked_at) : 0;
      const availabilityChecked = listing?.availability_checked_at ? Date.parse(listing.availability_checked_at) : 0;
      const listingValidUntil = listing?.valid_until ? Date.parse(listing.valid_until) : Number.POSITIVE_INFINITY;
      if (!listing || listing.product_id !== item.product_id || listing.listing_status !== "published" ||
          listing.currency_code !== "NGN" || !["available", "limited", "preorder", "made_to_order"].includes(listing.availability_status) ||
          listing.gift_order_supported !== true || !Array.isArray(listing.fulfilment_modes) ||
          !listing.fulfilment_modes.some((mode: string) => ["collection", "delivery"].includes(mode)) ||
          priceChecked < freshnessCutoff || availabilityChecked < freshnessCutoff ||
          listingValidUntil <= Date.now() || !store || store.store_status !== "active" ||
          !stateId || !partnerCity || partnerCity.state_id !== stateId ||
          !merchant || merchant.merchant_status !== "active" || merchant.verification_status !== "verified" ||
          merchant.agreement_status !== "signed" || !product || product.product_status !== "published" ||
          product.is_gift_eligible !== true || product.product_type !== "physical") {
        throw Object.assign(new Error("A selected merchant product is no longer eligible or freshly priced. Update your Surprise before payment."), { status: 409, code: "SURPRISE_PRODUCT_UNAVAILABLE" });
      }
      const quantity = Number(item.quantity);
      const unitPrice = BigInt(String(listing.retail_price_minor));
      const lineTotal = unitPrice * BigInt(quantity);
      if (lineTotal <= 0n || lineTotal > 9007199254740991n) {
        throw Object.assign(new Error("A selected product total is outside the supported range."), { status: 409, code: "SURPRISE_PRODUCT_PRICE_INVALID" });
      }
      const updateResult = await service.from("surprise_order_items")
        .update({ unit_price_minor: unitPrice.toString(), line_total_minor: lineTotal.toString(), currency_code: "NGN" })
        .eq("id", item.id).eq("order_id", order.id);
      if (updateResult.error) throw new Error("The selected merchant product quote could not be saved.");
      productSubtotal += lineTotal;
      productItems.push({
        productId: item.product_id,
        listingId: item.merchant_listing_id,
        name: product.product_name,
        merchantName: merchant.public_display_name,
        quantity,
        unitPriceMinor: unitPrice.toString(),
        lineTotalMinor: lineTotal.toString(),
      });
    }
  } else if (orderItems.length) {
    throw Object.assign(new Error("A card-only Surprise cannot contain marketplace product lines."), { status: 409, code: "SURPRISE_ORDER_TYPE_MISMATCH" });
  }

  const productSubtotalMinor = productSubtotal.toString();
  if (order.order_type === "product_plus_card" && productSubtotal <= 0n) {
    throw Object.assign(new Error("A valid merchant product is required for this product-plus-card quote."), { status: 409, code: "SURPRISE_PRODUCT_SUBTOTAL_INVALID" });
  }
  const orderSubtotalUpdate = await service.from("surprise_orders")
    .update({ product_subtotal_minor: productSubtotalMinor })
    .eq("id", order.id).eq("sender_user_id", user.id).eq("order_status", "draft");
  if (orderSubtotalUpdate.error) throw new Error("The updated product total could not be saved.");

  const calculatedAt = now.toISOString();
  const validUntil = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  const quote = calculateSurpriseCardPrice({
    orderId: order.id,
    orderReference: order.order_reference,
    currencyCode: "NGN",
    pricingRuleVersion: rule.rule_code + ":" + rule.updated_at,
    calculatedAt,
    validUntil,
    components: trustedComponents,
    orderType: order.order_type as "card_only" | "product_plus_card",
    productSubtotalMinor,
  });
  const lines = quote.lines.filter((line) => visibleComponentIds.has(line.componentId))
    .map((line) => ({ code: line.code, label: line.label, amountMinor: line.amountMinor }));
  return successResponse({
    quoteType: "preview",
    orderId: quote.orderId,
    orderReference: quote.orderReference,
    currencyCode: quote.currencyCode,
    minorUnit: quote.minorUnit,
    validUntil: quote.validUntil,
    cardPriceMinor: quote.cardPriceMinor,
    printingFeeMinor: quote.printingFeeMinor,
    packagingFeeMinor: quote.packagingFeeMinor,
    deliveryFeeMinor: quote.deliveryFeeMinor,
    serviceFeeMinor: quote.serviceFeeMinor,
    otherFeeMinor: quote.otherFeeMinor,
    taxMinor: quote.taxMinor,
    discountMinor: quote.discountMinor,
    totalAmountMinor: quote.totalAmountMinor,
    productSubtotalMinor: quote.productSubtotalMinor,
    productItems,
    lines,
  }, "Your card price preview is ready.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "calculate-order-price", allowedMethods: ["POST"] });

Deno.serve(handler);
