/**
 * Rewario — Digital gift composition contract.
 *
 * A digital gift has exactly one route. This module validates route identity
 * and customer selections; it deliberately does not calculate prices, reserve
 * funds, debit a wallet, accept payment status, or claim fulfilment.
 *
 * Prices and eligibility must be resolved by a trusted server-side quote
 * against current catalogue, merchant listing, recipient-city and provider data.
 */

export type DigitalGiftRoute =
  | {
      route: "rewario_credits";
      amount: string;
    }
  | {
      route: "merchant_product";
      listing_id: string;
      store_id: string;
      recipient_city_id: string;
    }
  | {
      route: "electronic_service";
      service_type: "airtime" | "data" | "utility";
      service_code: string;
      recipient_phone: string;
      network_code?: string;
      offer_code?: string;
      utility_account_reference?: string;
    };

export interface DigitalGiftComposition {
  version: 1;
  route: DigitalGiftRoute;
}

export interface DigitalGiftQuoteLine {
  code: string;
  amount_minor: string;
  currency_code: "NGN";
  description: string;
}

export interface DigitalGiftServerQuote {
  quote_id: string;
  composition_version: 1;
  route: DigitalGiftRoute["route"];
  currency_code: "NGN";
  subtotal_minor: string;
  fees_minor: string;
  total_minor: string;
  lines: DigitalGiftQuoteLine[];
  expires_at: string;
}

export class DigitalGiftCompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DigitalGiftCompositionError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHONE = /^\+[1-9]\d{7,14}$/;
const MONEY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DigitalGiftCompositionError(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: string[], label: string): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    throw new DigitalGiftCompositionError(`${label} contains unsupported fields: ${unknown.join(", ")}.`);
  }
}

function requiredUuid(value: unknown, label: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new DigitalGiftCompositionError(`${label} must be a valid identifier.`);
  }
  return value;
}

function requiredCode(value: unknown, label: string): string {
  if (typeof value !== "string" || !CODE.test(value)) {
    throw new DigitalGiftCompositionError(`${label} is invalid.`);
  }
  return value;
}

function requiredPhone(value: unknown): string {
  if (typeof value !== "string" || !PHONE.test(value)) {
    throw new DigitalGiftCompositionError("Recipient phone must use international format.");
  }
  return value;
}

/**
 * Parse one customer-selected route. Client-supplied prices, fees, balances,
 * payment references and fulfilment statuses are rejected by exact-key checks.
 */
export function parseDigitalGiftComposition(value: unknown): DigitalGiftComposition {
  const root = object(value, "Digital gift composition");
  exactKeys(root, ["version", "route"], "Digital gift composition");
  if (root.version !== 1) {
    throw new DigitalGiftCompositionError("Unsupported digital gift composition version.");
  }

  const route = object(root.route, "Digital gift route");
  if (route.route === "rewario_credits") {
    exactKeys(route, ["route", "amount"], "Rewario Credits route");
    if (typeof route.amount !== "string" || !MONEY.test(route.amount)) {
      throw new DigitalGiftCompositionError("Enter a valid positive Rewario Credits amount.");
    }
    const [whole, fraction = ""] = route.amount.split(".");
    const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0") || "0");
    if (minor <= 0n || minor > 999_999_999_999_99n) {
      throw new DigitalGiftCompositionError("Rewario Credits amount is outside the permitted range.");
    }
    return { version: 1, route: { route: "rewario_credits", amount: route.amount } };
  }

  if (route.route === "merchant_product") {
    exactKeys(route, ["route", "listing_id", "store_id", "recipient_city_id"], "Merchant product route");
    return {
      version: 1,
      route: {
        route: "merchant_product",
        listing_id: requiredUuid(route.listing_id, "Merchant listing"),
        store_id: requiredUuid(route.store_id, "Collection store"),
        recipient_city_id: requiredUuid(route.recipient_city_id, "Recipient city"),
      },
    };
  }

  if (route.route === "electronic_service") {
    exactKeys(route, [
      "route", "service_type", "service_code", "recipient_phone",
      "network_code", "offer_code", "utility_account_reference",
    ], "Electronic service route");
    if (route.service_type !== "airtime" && route.service_type !== "data" && route.service_type !== "utility") {
      throw new DigitalGiftCompositionError("Choose airtime, data or utility.");
    }
    const serviceType = route.service_type;
    const networkCode = route.network_code === undefined ? undefined : requiredCode(route.network_code, "Network code");
    const offerCode = route.offer_code === undefined ? undefined : requiredCode(route.offer_code, "Offer code");
    const utilityReference = route.utility_account_reference;
    if (serviceType === "airtime" && (!networkCode || offerCode || utilityReference !== undefined)) {
      throw new DigitalGiftCompositionError("Airtime requires a network and does not accept data or utility fields.");
    }
    if (serviceType === "data" && (!networkCode || !offerCode || utilityReference !== undefined)) {
      throw new DigitalGiftCompositionError("Data requires a network and an approved data offer.");
    }
    if (serviceType === "utility" && (networkCode || offerCode || typeof utilityReference !== "string" || utilityReference.trim().length < 3 || utilityReference.length > 120)) {
      throw new DigitalGiftCompositionError("Utility requires a valid customer or meter reference.");
    }
    return {
      version: 1,
      route: {
        route: "electronic_service",
        service_type: serviceType,
        service_code: requiredCode(route.service_code, "Service code"),
        recipient_phone: requiredPhone(route.recipient_phone),
        ...(networkCode ? { network_code: networkCode } : {}),
        ...(offerCode ? { offer_code: offerCode } : {}),
        ...(typeof utilityReference === "string" ? { utility_account_reference: utilityReference.trim() } : {}),
      },
    };
  }

  throw new DigitalGiftCompositionError("Choose one supported digital gift route.");
}

/** Guard a trusted quote against arithmetic or currency inconsistencies. */
export function assertValidDigitalGiftQuote(quote: DigitalGiftServerQuote): void {
  if (quote.composition_version !== 1 || quote.currency_code !== "NGN" ||
      !/^\d+$/.test(quote.subtotal_minor) || !/^\d+$/.test(quote.fees_minor) ||
      !/^\d+$/.test(quote.total_minor)) {
    throw new DigitalGiftCompositionError("The server quote is invalid.");
  }
  if (BigInt(quote.subtotal_minor) + BigInt(quote.fees_minor) !== BigInt(quote.total_minor)) {
    throw new DigitalGiftCompositionError("The server quote totals do not reconcile.");
  }
  if (!Number.isFinite(Date.parse(quote.expires_at))) {
    throw new DigitalGiftCompositionError("The server quote expiry is invalid.");
  }
}
