/**
 * Rewario — Merchant catalogue import contract.
 * Pure validation and selection helpers. No network, persistence or publication.
 */
export const CATALOGUE_IMPORT_SOURCES = ["manual", "shopify", "woocommerce", "csv", "website_review"] as const;
export type CatalogueImportSource = (typeof CATALOGUE_IMPORT_SOURCES)[number];
export type CatalogueParticipantKind = "customer_facing_merchant" | "procurement_supplier" | "service_partner";
export type CatalogueProductListingPolicy = "merchant_storefront" | "rewario_branded_marketplace";

/**
 * Participant identity visibility and product publication are independent.
 * A supplier/partner-sourced product may be public under Rewario branding while
 * the source participant remains private. Merchant storefront fields require
 * a separately approved public-merchant relationship.
 */
export function getCatalogueParticipantVisibility(kind: CatalogueParticipantKind, relationshipApproved = false): {
  participantIdentityVisible: boolean;
  storefrontVisible: boolean;
  addressVisible: boolean;
  productsMayAppearInRewarioMarketplace: boolean;
  publicationRequiresRewarioApproval: boolean;
  productListingPolicy: CatalogueProductListingPolicy;
} {
  if (kind === "customer_facing_merchant") return {
    participantIdentityVisible: relationshipApproved,
    storefrontVisible: relationshipApproved,
    addressVisible: relationshipApproved,
    productsMayAppearInRewarioMarketplace: relationshipApproved,
    publicationRequiresRewarioApproval: true,
    productListingPolicy: "merchant_storefront",
  };
  return {
    participantIdentityVisible: false,
    storefrontVisible: false,
    addressVisible: false,
    productsMayAppearInRewarioMarketplace: true,
    publicationRequiresRewarioApproval: true,
    productListingPolicy: "rewario_branded_marketplace",
  };
}

export type CatalogueProductExperience = "digital_gift_merchant_redemption" | "rewario_surprises_internal_sourcing";

/** Defines the permitted public experience for each product channel. */
export function getCatalogueProductExperience(channel: CatalogueProductExperience): {
  customerCanBrowseProducts: boolean;
  customerCanChooseMerchant: boolean;
  customerCanSeeMerchantStoreAndLocation: boolean;
  sourceSupplierOrPartnerVisible: boolean;
  staffCanSeeProcurementSource: boolean;
  customerFacingBrand: "merchant" | "rewario";
} {
  if (channel === "digital_gift_merchant_redemption") return {
    customerCanBrowseProducts: true,
    customerCanChooseMerchant: true,
    customerCanSeeMerchantStoreAndLocation: true,
    sourceSupplierOrPartnerVisible: false,
    staffCanSeeProcurementSource: true,
    customerFacingBrand: "merchant",
  };
  return {
    customerCanBrowseProducts: true,
    customerCanChooseMerchant: false,
    customerCanSeeMerchantStoreAndLocation: false,
    sourceSupplierOrPartnerVisible: false,
    staffCanSeeProcurementSource: true,
    customerFacingBrand: "rewario",
  };
}

export type CatalogueItemEntryMethod = "manual" | "store_import" | "bulk_file";

export type CatalogueImportItemStatus = "staged" | "selected" | "skipped" | "needs_review" | "approved" | "published" | "rejected";

export interface ImportedCatalogueItem {
  source: CatalogueImportSource;
  externalId: string;
  title: string;
  description: string | null;
  sku: string | null;
  productUrl: string | null;
  imageUrls: string[];
  currencyCode: string;
  priceMinor: number;
  compareAtPriceMinor: number | null;
  availableQuantity: number | null;
  status: CatalogueImportItemStatus;
}
export class CatalogueImportError extends Error {
  constructor(public readonly code: "INVALID_SOURCE" | "INVALID_URL" | "INSECURE_URL" | "INVALID_ITEM" | "INVALID_PRICE" | "INVALID_STOCK" | "INVALID_IMAGE" | "DUPLICATE_EXTERNAL_ID", message: string) {
    super(message); this.name = "CatalogueImportError";
  }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new CatalogueImportError("INVALID_ITEM", field + " is invalid.");
  }
  return value.trim();
}
function optionalText(value: unknown, field: string, max: number): string | null {
  return value === null || value === undefined || value === "" ? null : requiredText(value, field, max);
}
function secureHttpsUrl(value: unknown, image = false): string {
  if (typeof value !== "string" || value.length > 2048) {
    throw new CatalogueImportError(image ? "INVALID_IMAGE" : "INVALID_URL", "A secure HTTPS URL is required.");
  }
  let url: URL;
  try { url = new URL(value); } catch {
    throw new CatalogueImportError(image ? "INVALID_IMAGE" : "INVALID_URL", "The supplied URL is invalid.");
  }
  const host = url.hostname.toLowerCase();
  const ipLiteral = /^\[?[0-9a-f:.]+\]?$/i.test(host);
  const privateHost = host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
    host === "0.0.0.0" || host === "127.0.0.1" || host === "::1" ||
    /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || ipLiteral || privateHost) {
    throw new CatalogueImportError(image ? "INVALID_IMAGE" : "INSECURE_URL", "Only public HTTPS URLs without embedded credentials are accepted.");
  }
  url.hash = "";
  return url.toString();
}
/** URL validation only. This is not SSRF protection or proof of domain ownership. */
export function validateMerchantWebsiteUrl(value: unknown): string {
  return secureHttpsUrl(value);
}
export function normalizeImportedCatalogueItem(input: unknown, source: CatalogueImportSource): ImportedCatalogueItem {
  if (!isRecord(input)) throw new CatalogueImportError("INVALID_ITEM", "Imported product must be an object.");
  const externalId = requiredText(input.externalId, "External product ID", 160);
  const title = requiredText(input.title, "Product title", 250);
  const description = optionalText(input.description, "Product description", 5000);
  const sku = optionalText(input.sku, "SKU", 120);
  const productUrl = input.productUrl == null ? null : secureHttpsUrl(input.productUrl);
  if (!Number.isSafeInteger(input.priceMinor) || (input.priceMinor as number) < 0) {
    throw new CatalogueImportError("INVALID_PRICE", "Price must be a non-negative integer in minor currency units.");
  }
  const compareAt = input.compareAtPriceMinor ?? null;
  if (compareAt !== null && (!Number.isSafeInteger(compareAt) || (compareAt as number) < 0)) {
    throw new CatalogueImportError("INVALID_PRICE", "Compare-at price is invalid.");
  }
  const quantity = input.availableQuantity ?? null;
  if (quantity !== null && (!Number.isSafeInteger(quantity) || (quantity as number) < 0)) {
    throw new CatalogueImportError("INVALID_STOCK", "Available stock must be a non-negative integer or unknown.");
  }
  if (typeof input.currencyCode !== "string" || !/^[A-Z]{3}$/.test(input.currencyCode)) {
    throw new CatalogueImportError("INVALID_PRICE", "Currency must be an uppercase ISO 4217 code.");
  }
  const rawImages = input.imageUrls ?? [];
  if (!Array.isArray(rawImages) || rawImages.length > 20) {
    throw new CatalogueImportError("INVALID_IMAGE", "Product images are invalid.");
  }
  return {
    source, externalId, title, description, sku, productUrl,
    imageUrls: rawImages.map((value) => secureHttpsUrl(value, true)),
    currencyCode: input.currencyCode, priceMinor: input.priceMinor as number,
    compareAtPriceMinor: compareAt as number | null,
    availableQuantity: quantity as number | null, status: "staged",
  };
}
export function assertUniqueExternalProductIds(items: readonly ImportedCatalogueItem[]): void {
  const seen = new Set<string>();
  for (const item of items) {
    const key = item.source + ":" + item.externalId;
    if (seen.has(key)) throw new CatalogueImportError("DUPLICATE_EXTERNAL_ID", "The import contains a duplicate product identifier.");
    seen.add(key);
  }
}
export function selectImportedCatalogueItems(items: readonly ImportedCatalogueItem[], selectedIds: readonly string[] | "all"): ImportedCatalogueItem[] {
  const selected = selectedIds === "all" ? null : new Set(selectedIds);
  return items.map((item) => item.status === "staged" && (selected === null || selected.has(item.externalId))
    ? { ...item, status: "selected" } : { ...item });
}
export function getCatalogueImportPublicationEligibility(item: ImportedCatalogueItem, sourceParticipantApproved: boolean, fulfilmentVerified: boolean): { eligible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (item.status !== "approved") reasons.push("Product requires merchant/admin approval.");
  if (!sourceParticipantApproved) reasons.push("The source merchant, supplier or partner is not approved for this relationship.");
  if (!fulfilmentVerified) reasons.push("Fulfilment or redemption capability is not verified.");
  if (item.availableQuantity === null) reasons.push("Stock quantity is unknown and needs review.");
  return { eligible: reasons.length === 0, reasons };
}
