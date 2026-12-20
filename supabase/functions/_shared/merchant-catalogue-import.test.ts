import {
  assertUniqueExternalProductIds, CatalogueImportError,
  getCatalogueImportPublicationEligibility, getCatalogueParticipantVisibility, getCatalogueProductExperience, normalizeImportedCatalogueItem,
  selectImportedCatalogueItems, validateMerchantWebsiteUrl,
} from "./merchant-catalogue-import.ts";
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function throwsCode(fn: () => unknown, code: string): void {
  try { fn(); } catch (error) {
    assert(error instanceof CatalogueImportError, "Expected import error.");
    assert(error.code === code, "Unexpected error code: " + error.code); return;
  }
  throw new Error("Expected " + code);
}
Deno.test("manual product entry uses the same safe staged catalogue contract", () => {
  const item = normalizeImportedCatalogueItem({ externalId: "manual-1", title: "Handmade card", currencyCode: "NGN", priceMinor: 250000, availableQuantity: 8 }, "manual");
  assert(item.source === "manual" && item.status === "staged", "Manual products must enter staging.");
});
Deno.test("only customer-facing merchants expose storefronts and addresses", () => {
  const merchant = getCatalogueParticipantVisibility("customer_facing_merchant", true);
  const supplier = getCatalogueParticipantVisibility("procurement_supplier");
  const servicePartner = getCatalogueParticipantVisibility("service_partner");
  const pendingMerchant = getCatalogueParticipantVisibility("customer_facing_merchant");
  assert(!pendingMerchant.participantIdentityVisible && !pendingMerchant.storefrontVisible && !pendingMerchant.addressVisible, "Unapproved merchant profile must remain private.");
  assert(merchant.participantIdentityVisible && merchant.storefrontVisible && merchant.addressVisible, "Separately approved merchant identity/storefront fields may be public.");
  assert(merchant.productsMayAppearInRewarioMarketplace && merchant.publicationRequiresRewarioApproval, "Merchant products still require Rewario publication approval.");
  assert(!supplier.participantIdentityVisible && !supplier.storefrontVisible && !supplier.addressVisible, "Supplier identity and address must remain private.");
  assert(supplier.productsMayAppearInRewarioMarketplace && supplier.publicationRequiresRewarioApproval && supplier.productListingPolicy === "rewario_branded_marketplace", "Supplier products may be published as Rewario items without exposing the supplier.");
  assert(!servicePartner.participantIdentityVisible && !servicePartner.storefrontVisible && !servicePartner.addressVisible, "Partner identity and address must remain private.");
  assert(servicePartner.productsMayAppearInRewarioMarketplace && servicePartner.publicationRequiresRewarioApproval && servicePartner.productListingPolicy === "rewario_branded_marketplace", "Partner products may be published as Rewario items without exposing the partner.");
});
Deno.test("website URL requires public HTTPS and rejects credentials or local targets", () => {
  assert(validateMerchantWebsiteUrl("https://shop.example.ng/products") === "https://shop.example.ng/products", "URL normalization failed.");
  throwsCode(() => validateMerchantWebsiteUrl("http://shop.example.ng"), "INSECURE_URL");
  throwsCode(() => validateMerchantWebsiteUrl("https://u:p@shop.example.ng"), "INSECURE_URL");
  throwsCode(() => validateMerchantWebsiteUrl("https://127.0.0.1/admin"), "INSECURE_URL");
});
Deno.test("normalizes products to staged state and integer minor currency units", () => {
  const item = normalizeImportedCatalogueItem({
    externalId: "sku-100", title: "Gift basket", description: "Curated basket", sku: "HB-100",
    productUrl: "https://shop.example.ng/products/hb-100", imageUrls: ["https://cdn.example.ng/a.webp"],
    currencyCode: "NGN", priceMinor: 1250000, compareAtPriceMinor: 1400000, availableQuantity: 12,
  }, "website_review");
  assert(item.priceMinor === 1250000 && item.status === "staged" && item.availableQuantity === 12, "Normalized fields are incorrect.");
});
Deno.test("rejects invalid price, stock and insecure image URLs", () => {
  const base = { externalId: "p1", title: "Product", currencyCode: "NGN", priceMinor: 1000 };
  throwsCode(() => normalizeImportedCatalogueItem({ ...base, priceMinor: 1.25 }, "csv"), "INVALID_PRICE");
  throwsCode(() => normalizeImportedCatalogueItem({ ...base, availableQuantity: -1 }, "csv"), "INVALID_STOCK");
  throwsCode(() => normalizeImportedCatalogueItem({ ...base, imageUrls: ["http://cdn.example.ng/a.jpg"] }, "csv"), "INVALID_IMAGE");
});
Deno.test("rejects duplicate external IDs within a source", () => {
  const item = normalizeImportedCatalogueItem({ externalId: "same", title: "Product", currencyCode: "NGN", priceMinor: 500 }, "shopify");
  throwsCode(() => assertUniqueExternalProductIds([item, { ...item }]), "DUPLICATE_EXTERNAL_ID");
});
Deno.test("supports select all and individual staged product selection", () => {
  const items = ["a", "b"].map((externalId) => normalizeImportedCatalogueItem({ externalId, title: externalId, currencyCode: "NGN", priceMinor: 100 }, "csv"));
  assert(selectImportedCatalogueItems(items, "all").every((item) => item.status === "selected"), "Select all failed.");
  const one = selectImportedCatalogueItems(items, ["a"]);
  assert(one[0].status === "selected" && one[1].status === "staged", "Individual selection failed.");
});
Deno.test("publication requires product approval, merchant approval and verified fulfilment", () => {
  const item = normalizeImportedCatalogueItem({ externalId: "p", title: "Product", currencyCode: "NGN", priceMinor: 100, availableQuantity: 2 }, "csv");
  assert(getCatalogueImportPublicationEligibility({ ...item, status: "approved" }, true, true).eligible, "Approved item should qualify.");
  const blocked = getCatalogueImportPublicationEligibility(item, false, false);
  assert(!blocked.eligible && blocked.reasons.length >= 3, "Unapproved item should be blocked.");
});

Deno.test("digital gift item restriction uses public merchant listings and recipient merchant choice", () => {
  const experience = getCatalogueProductExperience("digital_gift_merchant_redemption");
  assert(experience.customerCanBrowseProducts && experience.customerCanChooseMerchant, "Sender and recipient must be able to browse/select participating merchants.");
  assert(experience.customerCanSeeMerchantStoreAndLocation && !experience.sourceSupplierOrPartnerVisible, "Only approved merchant storefront/location may be exposed.");
  assert(experience.customerFacingBrand === "merchant", "Digital merchant redemption should retain the merchant storefront identity.");
});
Deno.test("Rewario Surprises hides source suppliers and partners from customers", () => {
  const experience = getCatalogueProductExperience("rewario_surprises_internal_sourcing");
  assert(experience.customerCanBrowseProducts && !experience.customerCanChooseMerchant, "Customer sees Rewario Surprise products, not supplier choices.");
  assert(!experience.customerCanSeeMerchantStoreAndLocation && !experience.sourceSupplierOrPartnerVisible, "Supplier/partner identity and location must not leak.");
  assert(experience.staffCanSeeProcurementSource && experience.customerFacingBrand === "rewario", "Only authorised staff access sourcing details; customer sees Rewario.");
});
