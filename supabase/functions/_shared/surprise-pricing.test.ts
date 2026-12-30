import {
  calculateSurpriseCardPrice,
  SurprisePricingError,
  type SurpriseCardPricingInput,
  type SurprisePriceComponentCode,
} from "./surprise-pricing.ts";

const codes: SurprisePriceComponentCode[] = [
  "card", "printing", "packaging", "delivery",
  "service", "other", "tax", "discount",
];

function makeInput(
  overrides: Partial<SurpriseCardPricingInput> = {},
): SurpriseCardPricingInput {
  return {
    orderId: "order-123",
    orderReference: "RS-123",
    currencyCode: "NGN",
    pricingRuleVersion: "surprise-card-ng-v1",
    calculatedAt: "2026-12-19T10:00:00.000Z",
    validUntil: "2026-12-19T10:15:00.000Z",
    components: codes.map((code) => ({
      code,
      label: code,
      amountMinor: ({
        card: "150000",
        printing: "25000",
        packaging: "10000",
        delivery: "35000",
        service: "5000",
        other: "0",
        tax: "0",
        discount: "0",
      } as Record<string, string>)[code],
      pricingRuleId: `rule-${code}`,
      pricingRuleCode: `SURPRISE_${code.toUpperCase()}`,
      componentId: `component-${code}`,
    })),
    ...overrides,
  };
}

Deno.test("calculates all card-only fees using integer kobo", () => {
  const result = calculateSurpriseCardPrice(makeInput());
  if (result.cardPriceMinor !== "150000") throw new Error("Card price mismatch.");
  if (result.printingFeeMinor !== "25000") throw new Error("Printing fee mismatch.");
  if (result.packagingFeeMinor !== "10000") throw new Error("Packaging fee mismatch.");
  if (result.deliveryFeeMinor !== "35000") throw new Error("Delivery fee mismatch.");
  if (result.serviceFeeMinor !== "5000") throw new Error("Service fee mismatch.");
  if (result.totalAmountMinor !== "225000") throw new Error("Total mismatch.");
  if (result.productSubtotalMinor !== "0") throw new Error("Card-only order must not include product subtotal.");
});

Deno.test("calculates tax and discount exactly without floating point", () => {
  const input = makeInput();
  input.components = input.components.map((item) => ({
    ...item,
    amountMinor: item.code === "tax" ? "11250" :
      item.code === "discount" ? "5000" : item.amountMinor,
  }));
  const result = calculateSurpriseCardPrice(input);
  if (result.totalAmountMinor !== "231250") throw new Error("Tax and discount calculation mismatch.");
});

Deno.test("requires every explicit component, including zero-valued fees", () => {
  const input = makeInput();
  input.components = input.components.filter((item) => item.code !== "other");
  try {
    calculateSurpriseCardPrice(input);
    throw new Error("Expected missing component error.");
  } catch (error) {
    if (!(error instanceof SurprisePricingError) || error.code !== "MISSING_PRICE_COMPONENT") throw error;
  }
});

Deno.test("rejects duplicate components", () => {
  const input = makeInput();
  input.components = [...input.components, input.components[0]];
  try {
    calculateSurpriseCardPrice(input);
    throw new Error("Expected duplicate component error.");
  } catch (error) {
    if (!(error instanceof SurprisePricingError) || error.code !== "DUPLICATE_PRICE_COMPONENT") throw error;
  }
});

Deno.test("rejects negative, fractional and malformed minor-unit amounts", () => {
  for (const invalid of ["-1", "1.5", "01", "1e3", "NaN"]) {
    const input = makeInput();
    input.components = input.components.map((item) =>
      item.code === "card" ? { ...item, amountMinor: invalid } : item
    );
    try {
      calculateSurpriseCardPrice(input);
      throw new Error(`Expected invalid amount error for ${invalid}.`);
    } catch (error) {
      if (!(error instanceof SurprisePricingError) || error.code !== "INVALID_PRICE_AMOUNT") throw error;
    }
  }
});

Deno.test("rejects discounts greater than the gross order amount", () => {
  const input = makeInput();
  input.components = input.components.map((item) =>
    item.code === "discount" ? { ...item, amountMinor: "999999999" } : item
  );
  try {
    calculateSurpriseCardPrice(input);
    throw new Error("Expected invalid total error.");
  } catch (error) {
    if (!(error instanceof SurprisePricingError) || error.code !== "INVALID_PRICE_TOTAL") throw error;
  }
});

Deno.test("rejects non-NGN currency and expired quote windows", () => {
  for (const input of [
    makeInput({ currencyCode: "USD" as "NGN" }),
    makeInput({ validUntil: "2026-12-19T09:59:59.000Z" }),
  ]) {
    try {
      calculateSurpriseCardPrice(input);
      throw new Error("Expected invalid pricing input.");
    } catch (error) {
      if (!(error instanceof SurprisePricingError)) throw error;
    }
  }
});

Deno.test("returns a reproducible pricing snapshot with rule provenance", () => {
  const result = calculateSurpriseCardPrice(makeInput());
  if (result.snapshot.schemaVersion !== 1) throw new Error("Snapshot version missing.");
  if (result.snapshot.lines.length !== 8) throw new Error("Expected eight priced lines.");
  if (result.snapshot.lines[0].pricingRuleCode !== "SURPRISE_CARD") throw new Error("Pricing provenance missing.");
  if (result.snapshot.totals.totalMinor !== result.totalAmountMinor) throw new Error("Snapshot total mismatch.");
});

Deno.test("includes the attached merchant product subtotal in product-plus-card totals", () => {
  const result = calculateSurpriseCardPrice(makeInput({
    orderType: "product_plus_card",
    productSubtotalMinor: "499900",
  }));
  if (result.productSubtotalMinor !== "499900") throw new Error("Product subtotal mismatch.");
  if (result.totalAmountMinor !== "724900") throw new Error("Product-plus-card total mismatch.");
  if (result.snapshot.orderType !== "product_plus_card") throw new Error("Order type missing from pricing snapshot.");
  if (result.snapshot.totals.subtotalMinor !== "724900") throw new Error("Product subtotal missing from snapshot.");
});

Deno.test("rejects a product subtotal on card-only orders and a missing product subtotal on product-plus-card orders", () => {
  for (const input of [
    makeInput({ productSubtotalMinor: "100" }),
    makeInput({ orderType: "product_plus_card" }),
  ]) {
    try {
      calculateSurpriseCardPrice(input);
      throw new Error("Expected order type/product subtotal mismatch.");
    } catch (error) {
      if (!(error instanceof SurprisePricingError) || error.code !== "INVALID_PRICE_TOTAL") throw error;
    }
  }
});
