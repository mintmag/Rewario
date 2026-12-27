import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { assertAllowedKeys, assertObject, parseJsonRequest, requiredString, ValidationError } from "../_shared/validation.ts";
import { successResponse } from "../_shared/response.ts";
import { calculateSurpriseCardPrice, SURPRISE_PRICE_COMPONENTS, type TrustedSurprisePriceComponent } from "../_shared/surprise-pricing.ts";
import { resolveSurpriseDeliveryQuote } from "../_shared/surprise-delivery.ts";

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
  if (order.order_type !== "card_only" || order.order_status !== "draft" || order.payment_status !== "unpaid" || order.currency_code !== "NGN") {
    throw new ValidationError("A price can only be requested for an unpaid physical card order.");
  }

  const deliveryQuote = await resolveSurpriseDeliveryQuote(service, {
    countryCode: "NG",
    state: order.delivery_state,
    city: order.delivery_city,
  });
  if (!Number.isSafeInteger(deliveryQuote.delivery_fee_minor) ||
      deliveryQuote.currency_code !== order.currency_code) {
    throw Object.assign(new Error("The confirmed delivery charge is not available for this location yet."), {
      status: 503, code: "SURPRISE_DELIVERY_PRICE_NOT_CONFIGURED",
    });
  }
  const deliverySnapshotUpdate = await service.from("surprise_orders").update({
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
  }).eq("id", order.id).eq("sender_user_id", user.id);
  if (deliverySnapshotUpdate.error) throw new Error("The delivery quote could not be refreshed before pricing.");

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
  let cityCode: string | null = null;
  const { data: country } = await service.from("countries").select("id")
    .eq("iso2", "NG").eq("is_active", true).maybeSingle();
  if (country && order.delivery_state) {
    const { data: state } = await service.from("states").select("id,code")
      .eq("country_id", country.id).eq("name", order.delivery_state).eq("is_active", true).maybeSingle();
    if (state) {
      stateCode = state.code;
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
      amountMinor: component.component_code === "delivery"
        ? String(deliveryQuote.delivery_fee_minor)
        : String(item.amount_minor),
      pricingRuleId: rule.id,
      pricingRuleCode: rule.rule_code,
      componentId: component.id,
    });
  }
  for (const code of SURPRISE_PRICE_COMPONENTS) {
    if (!seenCodes.has(code)) throw Object.assign(new Error("The price for this card order is not available yet."), { status: 503, code: "SURPRISE_PRICE_COMPONENTS_INCOMPLETE" });
  }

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
    lines,
  }, "Your card price preview is ready.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "calculate-order-price", allowedMethods: ["POST"] });

Deno.serve(handler);
