/**
 * Rewario Surprises — deterministic card-only price calculation.
 *
 * This module accepts only trusted, server-loaded price components.
 * It never reads client-submitted amounts and never uses floating point.
 * All values are integer NGN minor units (kobo).
 */

export const SURPRISE_PRICING_VERSION = "surprise-card-ng-v1";

export const SURPRISE_PRICE_COMPONENTS = [
  "card",
  "printing",
  "packaging",
  "delivery",
  "service",
  "other",
  "tax",
  "discount",
] as const;

export type SurprisePriceComponentCode =
  typeof SURPRISE_PRICE_COMPONENTS[number];

export interface TrustedSurprisePriceComponent {
  code: SurprisePriceComponentCode;
  label: string;
  amountMinor: string | bigint;
  pricingRuleId: string;
  pricingRuleCode: string;
  componentId: string;
}

export interface SurpriseCardPricingInput {
  orderId: string;
  orderReference: string;
  currencyCode: "NGN";
  pricingRuleVersion: string;
  calculatedAt: string;
  validUntil: string;
  components: readonly TrustedSurprisePriceComponent[];
  orderType?: "card_only" | "product_plus_card";
  productSubtotalMinor?: string | bigint;
}

export interface SurpriseCardPriceLine {
  code: SurprisePriceComponentCode;
  label: string;
  amountMinor: string;
  pricingRuleId: string;
  pricingRuleCode: string;
  componentId: string;
}

export interface SurpriseCardPriceResult {
  orderId: string;
  orderReference: string;
  currencyCode: "NGN";
  minorUnit: 2;
  pricingRuleVersion: string;
  calculatedAt: string;
  validUntil: string;
  productSubtotalMinor: string;
  cardPriceMinor: string;
  printingFeeMinor: string;
  packagingFeeMinor: string;
  deliveryFeeMinor: string;
  serviceFeeMinor: string;
  otherFeeMinor: string;
  taxMinor: string;
  discountMinor: string;
  totalAmountMinor: string;
  lines: SurpriseCardPriceLine[];
  snapshot: {
    schemaVersion: 1;
    service: "rewario_surprises";
    orderType: "card_only" | "product_plus_card";
    currencyCode: "NGN";
    minorUnit: 2;
    pricingRuleVersion: string;
    calculatedAt: string;
    validUntil: string;
    lines: SurpriseCardPriceLine[];
    totals: {
      subtotalMinor: string;
      feesMinor: string;
      taxMinor: string;
      discountMinor: string;
      totalMinor: string;
    };
  };
}

export class SurprisePricingError extends Error {
  readonly code:
    | "INVALID_PRICING_INPUT"
    | "MISSING_PRICE_COMPONENT"
    | "DUPLICATE_PRICE_COMPONENT"
    | "INVALID_PRICE_AMOUNT"
    | "INVALID_PRICE_RULE"
    | "INVALID_PRICE_DATES"
    | "INVALID_PRICE_TOTAL";

  constructor(
    code: SurprisePricingError["code"],
    message: string,
  ) {
    super(message);
    this.name = "SurprisePricingError";
    this.code = code;
  }
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 ||
      value.length > 200) {
    throw new SurprisePricingError(
      "INVALID_PRICING_INPUT",
      `A valid ${field} is required.`,
    );
  }
  return value.trim();
}

function parseMinorAmount(value: string | bigint, code: string): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new SurprisePricingError("INVALID_PRICE_AMOUNT", `Negative amount for ${code} is not allowed.`);
    }
    return value;
  }
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,17})$/.test(value)) {
    throw new SurprisePricingError("INVALID_PRICE_AMOUNT", `Invalid integer minor-unit amount for ${code}.`);
  }
  return BigInt(value);
}

function parseIsoDate(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    throw new SurprisePricingError("INVALID_PRICE_DATES", `Invalid ${field} timestamp.`);
  }
  return parsed;
}

/**
 * Calculates a complete NGN card-only quote from trusted configured prices.
 * All eight component types must be explicitly supplied, including zero-value
 * components. This prevents missing configuration from silently becoming free.
 */
export function calculateSurpriseCardPrice(
  input: SurpriseCardPricingInput,
): SurpriseCardPriceResult {
  if (!input || input.currencyCode !== "NGN" ||
      !Array.isArray(input.components)) {
    throw new SurprisePricingError("INVALID_PRICING_INPUT", "Only a configured NGN card-only price can be calculated.");
  }

  const orderType = input.orderType ?? "card_only";
  if (orderType !== "card_only" && orderType !== "product_plus_card") {
    throw new SurprisePricingError("INVALID_PRICING_INPUT", "Unsupported physical Surprise order type.");
  }
  const productSubtotal = parseMinorAmount(input.productSubtotalMinor ?? "0", "product");
  if ((orderType === "card_only" && productSubtotal !== 0n) ||
      (orderType === "product_plus_card" && productSubtotal <= 0n)) {
    throw new SurprisePricingError("INVALID_PRICE_TOTAL", "Product subtotal must match the selected Surprise order type.");
  }

  const orderId = requiredText(input.orderId, "order ID");
  const orderReference = requiredText(input.orderReference, "order reference");
  const pricingRuleVersion = requiredText(input.pricingRuleVersion, "pricing rule version");
  const calculatedAt = requiredText(input.calculatedAt, "calculation timestamp");
  const validUntil = requiredText(input.validUntil, "quote expiry timestamp");
  const calculatedMs = parseIsoDate(calculatedAt, "calculation");
  const expiryMs = parseIsoDate(validUntil, "expiry");

  if (expiryMs <= calculatedMs) {
    throw new SurprisePricingError("INVALID_PRICE_DATES", "Quote expiry must be later than its calculation time.");
  }

  const amounts = new Map<SurprisePriceComponentCode, bigint>();
  const lines: SurpriseCardPriceLine[] = [];

  for (const component of input.components) {
    if (!component || !SURPRISE_PRICE_COMPONENTS.includes(component.code)) {
      throw new SurprisePricingError("INVALID_PRICING_INPUT", "An unsupported price component was supplied.");
    }
    if (amounts.has(component.code)) {
      throw new SurprisePricingError("DUPLICATE_PRICE_COMPONENT", `Duplicate price component: ${component.code}.`);
    }

    const label = requiredText(component.label, "price component label");
    const pricingRuleId = requiredText(component.pricingRuleId, "pricing rule ID");
    const pricingRuleCode = requiredText(component.pricingRuleCode, "pricing rule code");
    const componentId = requiredText(component.componentId, "pricing component ID");
    const amount = parseMinorAmount(component.amountMinor, component.code);

    amounts.set(component.code, amount);
    lines.push({
      code: component.code,
      label,
      amountMinor: amount.toString(),
      pricingRuleId,
      pricingRuleCode,
      componentId,
    });
  }

  for (const code of SURPRISE_PRICE_COMPONENTS) {
    if (!amounts.has(code)) {
      throw new SurprisePricingError("MISSING_PRICE_COMPONENT", `Missing configured price component: ${code}.`);
    }
  }

  const card = amounts.get("card")!;
  const printing = amounts.get("printing")!;
  const packaging = amounts.get("packaging")!;
  const delivery = amounts.get("delivery")!;
  const service = amounts.get("service")!;
  const other = amounts.get("other")!;
  const tax = amounts.get("tax")!;
  const discount = amounts.get("discount")!;

  const subtotal = productSubtotal + card + printing + packaging + delivery + service + other;
  const grossWithTax = subtotal + tax;

  if (discount > grossWithTax) {
    throw new SurprisePricingError("INVALID_PRICE_TOTAL", "Discount cannot exceed the order amount including tax.");
  }

  const total = grossWithTax - discount;
  if (total > 9007199254740991n) {
    throw new SurprisePricingError("INVALID_PRICE_TOTAL", "The calculated order amount exceeds the supported safe range.");
  }

  const fees = printing + packaging + delivery + service + other;
  const snapshotLines = lines.map((line) => ({ ...line }));

  const snapshot = {
    schemaVersion: 1 as const,
    service: "rewario_surprises" as const,
    orderType,
    currencyCode: "NGN" as const,
    minorUnit: 2 as const,
    pricingRuleVersion,
    calculatedAt,
    validUntil,
    lines: snapshotLines,
    totals: {
      subtotalMinor: subtotal.toString(),
      feesMinor: fees.toString(),
      taxMinor: tax.toString(),
      discountMinor: discount.toString(),
      totalMinor: total.toString(),
    },
  };

  return {
    orderId,
    orderReference,
    currencyCode: "NGN",
    minorUnit: 2,
    pricingRuleVersion,
    calculatedAt,
    validUntil,
    productSubtotalMinor: productSubtotal.toString(),
    cardPriceMinor: card.toString(),
    printingFeeMinor: printing.toString(),
    packagingFeeMinor: packaging.toString(),
    deliveryFeeMinor: delivery.toString(),
    serviceFeeMinor: service.toString(),
    otherFeeMinor: other.toString(),
    taxMinor: tax.toString(),
    discountMinor: discount.toString(),
    totalAmountMinor: total.toString(),
    lines,
    snapshot,
  };
}
