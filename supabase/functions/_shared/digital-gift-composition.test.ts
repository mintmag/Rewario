import {
  assertMarketplaceGiftProductEligible,
  assertValidDigitalGiftQuote,
  DigitalGiftCompositionError,
  parseDigitalGiftComposition,
} from "./digital-gift-composition.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function rejects(operation: () => unknown, message: string): void {
  let rejected = false;
  try { operation(); } catch (error) {
    rejected = error instanceof DigitalGiftCompositionError;
  }
  assert(rejected, message);
}

const listingId = "123e4567-e89b-42d3-a456-426614174000";
const storeId = "123e4567-e89b-42d3-a456-426614174001";
const cityId = "123e4567-e89b-42d3-a456-426614174002";

Deno.test("marketplace product must be published and approved for gifting", () => {
  assertMarketplaceGiftProductEligible({
    product_name: "Premium Gift Hamper",
    product_status: "published",
    is_gift_eligible: true,
    is_marketplace_eligible: true,
  });
  rejects(() => assertMarketplaceGiftProductEligible({
    product_name: "Suspended Product",
    product_status: "suspended",
    is_gift_eligible: true,
    is_marketplace_eligible: true,
  }), "Suspended catalogue product must not be quotable.");
  rejects(() => assertMarketplaceGiftProductEligible({
    product_name: "Not a Gift",
    product_status: "published",
    is_gift_eligible: false,
    is_marketplace_eligible: true,
  }), "Product without gifting approval must not be quotable.");
  rejects(() => assertMarketplaceGiftProductEligible({
    product_name: "Private Product",
    product_status: "published",
    is_gift_eligible: true,
    is_marketplace_eligible: false,
  }), "Product outside marketplace must not be quotable.");
  rejects(() => assertMarketplaceGiftProductEligible(null), "Missing catalogue product must not be quotable.");
});

Deno.test("Rewario Credits route accepts a positive exact NGN amount", () => {
  const parsed = parseDigitalGiftComposition({
    version: 1,
    route: { route: "rewario_credits", amount: "59000.50" },
  });
  assert(parsed.route.route === "rewario_credits", "Wrong route returned.");
  assert(parsed.route.amount === "59000.50", "Amount precision changed.");
});

Deno.test("merchant product route requires an approved listing, store and recipient city identifiers", () => {
  const parsed = parseDigitalGiftComposition({
    version: 1,
    route: {
      route: "merchant_product",
      listing_id: listingId,
      store_id: storeId,
      recipient_city_id: cityId,
    },
  });
  assert(parsed.route.route === "merchant_product", "Wrong route returned.");
});

Deno.test("airtime route requires network and international recipient phone", () => {
  const parsed = parseDigitalGiftComposition({
    version: 1,
    route: {
      route: "electronic_service",
      service_type: "airtime",
      service_code: "airtime_ng",
      network_code: "mtn",
      recipient_phone: "+2348012345678",
    },
  });
  assert(parsed.route.route === "electronic_service", "Wrong route returned.");
});

Deno.test("data route requires an approved offer", () => {
  const parsed = parseDigitalGiftComposition({
    version: 1,
    route: {
      route: "electronic_service",
      service_type: "data",
      service_code: "data_ng",
      network_code: "mtn",
      offer_code: "mtn_1gb",
      recipient_phone: "+2348012345678",
    },
  });
  assert(parsed.route.route === "electronic_service", "Wrong route returned.");
});

Deno.test("utility route requires a customer or meter reference", () => {
  const parsed = parseDigitalGiftComposition({
    version: 1,
    route: {
      route: "electronic_service",
      service_type: "utility",
      service_code: "electricity",
      recipient_phone: "+2348012345678",
      utility_account_reference: "1234567890",
    },
  });
  assert(parsed.route.route === "electronic_service", "Wrong route returned.");
});

Deno.test("client cannot supply price, fees, balance, payment or fulfilment status", () => {
  rejects(() => parseDigitalGiftComposition({
    version: 1,
    route: { route: "merchant_product", listing_id: listingId, store_id: storeId,
      recipient_city_id: cityId, price_minor: "100", payment_status: "paid" },
  }), "Untrusted financial fields must be rejected.");
  rejects(() => parseDigitalGiftComposition({
    version: 1,
    route: { route: "rewario_credits", amount: "100", wallet_balance: "1000" },
  }), "Client-supplied wallet balance must be rejected.");
});

Deno.test("invalid route combinations and identifiers are rejected", () => {
  rejects(() => parseDigitalGiftComposition({
    version: 1, route: { route: "merchant_product", listing_id: "not-a-uuid",
      store_id: storeId, recipient_city_id: cityId },
  }), "Invalid listing identifier must be rejected.");
  rejects(() => parseDigitalGiftComposition({
    version: 1, route: { route: "electronic_service", service_type: "airtime",
      service_code: "airtime_ng", recipient_phone: "+2348012345678" },
  }), "Airtime without network must be rejected.");
  rejects(() => parseDigitalGiftComposition({
    version: 1, route: { route: "electronic_service", service_type: "data",
      service_code: "data_ng", network_code: "mtn", recipient_phone: "+2348012345678" },
  }), "Data without offer must be rejected.");
  rejects(() => parseDigitalGiftComposition({
    version: 1, route: { route: "rewario_credits", amount: "0" },
  }), "Zero-value credit gift must be rejected.");
  rejects(() => parseDigitalGiftComposition({
    version: 2, route: { route: "rewario_credits", amount: "100" },
  }), "Unknown schema version must be rejected.");
});

Deno.test("server quote totals must reconcile and use NGN", () => {
  assertValidDigitalGiftQuote({
    quote_id: "quote_1234567890123456",
    composition_version: 1,
    route: "rewario_credits",
    currency_code: "NGN",
    subtotal_minor: "10000",
    fees_minor: "250",
    total_minor: "10250",
    lines: [{ code: "credits", amount_minor: "10000", currency_code: "NGN", description: "Rewario Credits" }],
    expires_at: "2027-01-01T00:00:00.000Z",
  }, Date.parse("2026-12-31T23:50:00.000Z"));
  rejects(() => assertValidDigitalGiftQuote({
    quote_id: "quote_1234567890123456",
    composition_version: 1,
    route: "rewario_credits",
    currency_code: "NGN",
    subtotal_minor: "10000",
    fees_minor: "250",
    total_minor: "10000",
    lines: [],
    expires_at: "2027-01-01T00:00:00.000Z",
  }), "Non-reconciling quote must be rejected.");
});


Deno.test("server quote rejects line-item totals that differ from the subtotal", () => {
  rejects(() => assertValidDigitalGiftQuote({
    quote_id: "quote_1234567890123456",
    composition_version: 1,
    route: "rewario_credits",
    currency_code: "NGN",
    subtotal_minor: "10000",
    fees_minor: "250",
    total_minor: "10250",
    lines: [{ code: "credits", amount_minor: "9999", currency_code: "NGN", description: "Rewario Credits" }],
    expires_at: "2027-01-01T00:00:00.000Z",
  }, Date.parse("2026-12-31T00:00:00.000Z")), "Mismatched line-item subtotal must be rejected.");
});

Deno.test("server quote rejects expired and excessively long-lived quotes", () => {
  const base = {
    quote_id: "quote_1234567890123456",
    composition_version: 1 as const,
    route: "rewario_credits" as const,
    currency_code: "NGN" as const,
    subtotal_minor: "10000",
    fees_minor: "250",
    total_minor: "10250",
    lines: [{ code: "credits", amount_minor: "10000", currency_code: "NGN" as const, description: "Rewario Credits" }],
  };
  rejects(() => assertValidDigitalGiftQuote({ ...base, expires_at: "2026-12-30T00:00:00.000Z" }, Date.parse("2026-12-31T00:00:00.000Z")), "Expired quote must be rejected.");
  rejects(() => assertValidDigitalGiftQuote({ ...base, expires_at: "2027-01-02T00:00:00.000Z" }, Date.parse("2026-12-31T00:00:00.000Z")), "Quote lifetime beyond thirty minutes must be rejected.");
});
