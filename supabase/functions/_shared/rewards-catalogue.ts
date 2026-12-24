import { isRecord } from "./validation.ts";

function decimal(value: unknown, field: string, allowZero = false): string {
  const result = typeof value === "string" ? value
    : typeof value === "number" && Number.isSafeInteger(value) ? String(value)
    : typeof value === "bigint" ? value.toString() : "";
  if (!/^(0|[1-9][0-9]*)$/.test(result) || (!allowZero && result === "0")) {
    throw new Error(`Rewards catalogue contains an invalid ${field}.`);
  }
  return result;
}

function text(value: unknown, field: string, max: number, optional = false): string | null {
  if (optional && (value === null || value === undefined || value === "")) return null;
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new Error(`Rewards catalogue contains an invalid ${field}.`);
  }
  return value.trim();
}

function dateOrNull(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Rewards catalogue contains an invalid ${field}.`);
  }
  return value;
}

export function serializeRewardsCatalogueItem(input: unknown, now = Date.now()) {
  if (!isRecord(input)) throw new Error("Rewards catalogue item is invalid.");
  const id = text(input.id, "item ID", 36)!;
  const itemCode = text(input.item_code, "item code", 80)!;
  const itemName = text(input.item_name, "item name", 120)!;
  const description = text(input.description, "description", 500, true);
  const itemType = text(input.item_type, "item type", 40)!;
  const pointsCost = decimal(input.points_cost, "points cost");
  const availableQuantity = input.available_quantity === null || input.available_quantity === undefined
    ? null : decimal(input.available_quantity, "availability", true);
  const countryCode = text(input.country_code, "country code", 2, true);
  const startsAt = dateOrNull(input.starts_at, "start date");
  const endsAt = dateOrNull(input.ends_at, "end date");
  const validTypes = ["voucher", "airtime", "data", "marketplace_item", "service", "discount", "other"];
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      !/^[A-Z0-9_-]{2,80}$/.test(itemCode) || !validTypes.includes(itemType) ||
      (countryCode !== null && !/^[A-Z]{2}$/.test(countryCode))) {
    throw new Error("Rewards catalogue item contains invalid identifiers.");
  }
  const started = startsAt === null || Date.parse(startsAt) <= now;
  const notEnded = endsAt === null || Date.parse(endsAt) > now;
  const inRegion = countryCode === null || countryCode === "NG";
  const inStock = availableQuantity === null || BigInt(availableQuantity) > 0n;
  return {
    id, item_code: itemCode, item_name: itemName, description, item_type: itemType,
    points_cost: pointsCost, availability: !inStock ? "out_of_stock" : !started ? "not_started" : !notEnded ? "ended" : !inRegion ? "region_unavailable" : "available",
    starts_at: startsAt, ends_at: endsAt,
  };
}

export function buildRewardsCatalogueEligibility(account: unknown, item: ReturnType<typeof serializeRewardsCatalogueItem>) {
  if (!isRecord(account)) throw new Error("Rewards account data is invalid.");
  const status = account.account_status;
  const balance = decimal(account.points_balance, "points balance", true);
  const accountEligible = status === "active";
  const available = item.availability === "available";
  const sufficientPoints = BigInt(balance) >= BigInt(item.points_cost);
  return {
    account_eligible: accountEligible,
    catalogue_available: available,
    points_sufficient: sufficientPoints,
    points_shortfall: sufficientPoints ? "0" : (BigInt(item.points_cost) - BigInt(balance)).toString(),
    redemption_enabled: false,
  };
}
