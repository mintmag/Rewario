import { ValidationError } from "./validation.ts";

export interface GiftRecipientRedemptionRegion {
  countryCode: string;
  countryId: string;
  stateId: string;
  stateCode: string;
  stateName: string;
  cityId: string;
  cityName: string;
  citySlug: string;
  localMerchantLocationCount: number;
  networkMerchantLocationCount: number;
  localAvailable: boolean;
  networkAvailable: boolean;
  localEligibleListingIds: string[];
  networkEligibleListingIds: string[];
}

function cleanLocation(value: unknown, label: string): string {
  if (typeof value !== "string") throw new ValidationError("Enter the recipient's " + label + ".");
  const result = value.trim();
  if (result.length < 2 || result.length > 100 || !/^[\p{L}\p{M}0-9 .'-]+$/u.test(result)) {
    throw new ValidationError("Enter a valid recipient " + label + ".");
  }
  return result;
}

/**
 * Resolve the sender-entered recipient region against Rewario's canonical
 * location registry. Local coverage is reported separately from the wider
 * active network: digital gifts remain redeemable at any eligible merchant
 * location in the network, not only in the recipient's home city.
 */
export async function resolveGiftRecipientRedemptionRegion(
  service: any,
  input: { countryCode?: unknown; state?: unknown; city?: unknown },
): Promise<GiftRecipientRedemptionRegion> {
  const countryCode = typeof input.countryCode === "string" ? input.countryCode.trim().toUpperCase() : "NG";
  if (!/^[A-Z]{2}$/.test(countryCode)) throw new ValidationError("Choose a valid recipient country.");
  if (countryCode !== "NG") {
    throw new ValidationError("Digital merchant redemption is not yet available in that country. Choose a location with an active Rewario merchant network.");
  }
  const stateInput = cleanLocation(input.state, "state or region");
  const cityInput = cleanLocation(input.city, "city or town");

  const countryResult = await service.from("countries").select("id,iso2")
    .eq("iso2", countryCode).eq("is_active", true).maybeSingle();
  if (countryResult.error || !countryResult.data) {
    throw new ValidationError("Rewario has not activated digital redemption in that country.");
  }

  let stateResult = await service.from("states").select("id,code,name")
    .eq("country_id", countryResult.data.id).eq("is_active", true)
    .ilike("name", stateInput).maybeSingle();
  if (!stateResult.data && !stateResult.error) {
    stateResult = await service.from("states").select("id,code,name")
      .eq("country_id", countryResult.data.id).eq("is_active", true)
      .eq("code", stateInput.toUpperCase()).maybeSingle();
  }
  if (stateResult.error || !stateResult.data) {
    throw new ValidationError("That recipient state or region is not in Rewario's location directory. Check the spelling and try again.");
  }

  const cityResult = await service.from("cities").select("id,name,slug")
    .eq("state_id", stateResult.data.id).eq("is_active", true)
    .ilike("name", cityInput).maybeSingle();
  if (cityResult.error || !cityResult.data) {
    throw new ValidationError("That recipient city or town is not yet listed in Rewario's location directory.");
  }

  const [localStores, networkStores] = await Promise.all([
    service.from("marketplace_merchant_stores")
      .select("id,merchant:marketplace_merchants!inner(merchant_status,verification_status,agreement_status)")
      .eq("city_id", cityResult.data.id).eq("store_status", "active")
      .eq("merchant.merchant_status", "active")
      .eq("merchant.verification_status", "verified")
      .eq("merchant.agreement_status", "signed").limit(200),
    service.from("marketplace_merchant_stores")
      .select("id,city_id,city:cities!inner(state:states!inner(country:countries!inner(iso2))),merchant:marketplace_merchants!inner(merchant_status,verification_status,agreement_status)")
      .eq("city.state.country.iso2", countryCode)
      .eq("store_status", "active")
      .eq("merchant.merchant_status", "active")
      .eq("merchant.verification_status", "verified")
      .eq("merchant.agreement_status", "signed").limit(1000),
  ]);
  if (localStores.error || networkStores.error) {
    throw new Error("Rewario could not verify the active merchant network.");
  }
  const localStoreIds = (localStores.data ?? []).map((row: any) => row.id).filter((id: unknown): id is string => typeof id === "string");
  const networkStoreIds = (networkStores.data ?? []).map((row: any) => row.id).filter((id: unknown): id is string => typeof id === "string");
  if (!networkStoreIds.length) {
    throw new ValidationError("Rewario does not yet have an active merchant redemption network in this country.");
  }

  const freshness = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date().toISOString();
  const listingResult = await service.from("marketplace_merchant_product_listings")
    .select("id,store_id,product:marketplace_products!inner(product_status,is_gift_eligible)")
    .in("store_id", networkStoreIds)
    .eq("listing_status", "published")
    .eq("availability_status", "available")
    .eq("gift_order_supported", true)
    .gt("retail_price_minor", 0)
    .eq("currency_code", "NGN")
    .eq("product.product_status", "published")
    .eq("product.is_gift_eligible", true)
    .gte("price_checked_at", freshness)
    .gte("availability_checked_at", freshness)
    .or("valid_until.is.null,valid_until.gt." + nowIso)
    .limit(1000);
  if (listingResult.error) throw new Error("Rewario could not verify current merchant redemption availability.");
  const networkRows = listingResult.data ?? [];
  const networkEligibleListingIds = networkRows.map((row: any) => row.id).filter((id: unknown): id is string => typeof id === "string");
  const networkEligibleStoreIds = new Set(networkRows.map((row: any) => row.store_id).filter((id: unknown): id is string => typeof id === "string"));
  if (!networkEligibleListingIds.length) {
    throw new ValidationError("No active merchant location currently has a fresh gift-eligible listing in the Rewario network.");
  }

  const localStoreSet = new Set(localStoreIds);
  const localRows = networkRows.filter((row: any) => localStoreSet.has(row.store_id));
  const localEligibleListingIds = localRows.map((row: any) => row.id).filter((id: unknown): id is string => typeof id === "string");
  const localEligibleStoreIds = new Set(localRows.map((row: any) => row.store_id).filter((id: unknown): id is string => typeof id === "string"));

  return {
    countryCode,
    countryId: countryResult.data.id,
    stateId: stateResult.data.id,
    stateCode: stateResult.data.code,
    stateName: stateResult.data.name,
    cityId: cityResult.data.id,
    cityName: cityResult.data.name,
    citySlug: cityResult.data.slug,
    localMerchantLocationCount: localEligibleStoreIds.size,
    networkMerchantLocationCount: networkEligibleStoreIds.size,
    localAvailable: localEligibleListingIds.length > 0,
    networkAvailable: networkEligibleListingIds.length > 0,
    localEligibleListingIds,
    networkEligibleListingIds,
  };
}
