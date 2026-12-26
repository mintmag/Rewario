import { ValidationError } from "./validation.ts";

export interface GiftRecipientRedemptionRegion {
  countryCode: string;
  countryId: string;
  stateId: string;
  stateCode: string;
  stateName: string;
  cityId: string | null;
  cityName: string;
  citySlug: string;
  localMerchantLocationCount: number;
  networkMerchantLocationCount: number;
  localPartnerServiceCount: number;
  networkPartnerServiceCount: number;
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
  const cityInput = typeof input.city === "string" && input.city.trim().length > 0
    ? cleanLocation(input.city, "city or town")
    : "";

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

  const launchResult = await service.rpc("get_state_customer_launch_status", {
    p_country_code: countryCode,
    p_state_code: stateResult.data.code,
  });
  if (launchResult.error || !launchResult.data || launchResult.data.available !== true) {
    throw new ValidationError("Digital Gifts are not yet available in " + stateResult.data.name + ". Rewario will open the state when its digital redemption network and statewide Surprises fulfilment are both ready.");
  }

  // City is useful for nearby branch discovery, but it is not a customer-facing
  // activation boundary. An unlisted town must still inherit the active state
  // network; the recipient can browse actual participating branches.
  const cityResult = await service.from("cities").select("id,name,slug")
    .eq("state_id", stateResult.data.id).eq("is_active", true)
    .ilike("name", cityInput).maybeSingle();
  if (cityResult.error) throw new Error("Recipient city metadata could not be checked.");
  const resolvedCity = cityResult.data ?? { id: null, name: cityInput, slug: cityInput.toLowerCase().replace(/[^\p{L}\p{M}0-9]+/gu, "-").replace(/^-|-$/g, "") };

  const [localStores, networkStores] = await Promise.all([
    resolvedCity.id ? service.from("marketplace_merchant_stores")
      .select("id,merchant:marketplace_merchants!inner(merchant_status,verification_status,agreement_status)")
      .eq("city_id", resolvedCity.id).eq("store_status", "active")
      .eq("merchant.merchant_status", "active")
      .eq("merchant.verification_status", "verified")
      .eq("merchant.agreement_status", "signed").limit(200)
      : Promise.resolve({ data: [], error: null }),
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
  const freshness = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date().toISOString();
  const listingResult = networkStoreIds.length
    ? await service.from("marketplace_merchant_product_listings")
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
      .limit(1000)
    : { data: [], error: null };
  if (listingResult.error) throw new Error("Rewario could not verify current merchant redemption availability.");
  const networkRows = listingResult.data ?? [];
  const networkEligibleListingIds = networkRows.map((row: any) => row.id).filter((id: unknown): id is string => typeof id === "string");
  const networkEligibleStoreIds = new Set(networkRows.map((row: any) => row.store_id).filter((id: unknown): id is string => typeof id === "string"));
  const localStoreSet = new Set(localStoreIds);
  const localRows = networkRows.filter((row: any) => localStoreSet.has(row.store_id));
  const localEligibleListingIds = localRows.map((row: any) => row.id).filter((id: unknown): id is string => typeof id === "string");
  const localEligibleStoreIds = new Set(localRows.map((row: any) => row.store_id).filter((id: unknown): id is string => typeof id === "string"));

  // Partner services can also provide redemption in a recipient's region.
  // Accept only currently published offers from verified active providers,
  // with an active agreement and an explicitly available regional listing.
  const [partnerAvailability, partnerAgreements] = await Promise.all([
    service.from("partner_service_offer_availability")
      .select("offer_id,state_code,city_code,available_from,available_until,offer:partner_service_offers!inner(id,offer_status,currency_code,indicative_price_minor,provider_id,provider:partner_service_providers!inner(provider_status,verification_status),category:partner_service_categories!inner(is_active))")
      .eq("country_code", countryCode).eq("availability_status", "available").limit(2000),
    service.from("partner_service_agreements").select("provider_id")
      .eq("agreement_status", "active")
      .or("effective_from.is.null,effective_from.lte." + new Date().toISOString().slice(0, 10))
      .or("effective_until.is.null,effective_until.gte." + new Date().toISOString().slice(0, 10))
      .limit(2000),
  ]);
  if (partnerAvailability.error || partnerAgreements.error) {
    throw new Error("Rewario could not verify current partner redemption coverage.");
  }
  const agreedProviderIds = new Set((partnerAgreements.data ?? []).map((row: any) => row.provider_id));
  const currentTime = Date.now();
  const eligiblePartnerRows = (partnerAvailability.data ?? []).filter((row: any) => {
    const offer = Array.isArray(row.offer) ? row.offer[0] : row.offer;
    const provider = Array.isArray(offer?.provider) ? offer.provider[0] : offer?.provider;
    const category = Array.isArray(offer?.category) ? offer.category[0] : offer?.category;
    const starts = row.available_from ? Date.parse(row.available_from) : Number.NEGATIVE_INFINITY;
    const ends = row.available_until ? Date.parse(row.available_until) : Number.POSITIVE_INFINITY;
    return offer?.offer_status === "published" && offer?.currency_code === "NGN" &&
      Number(offer?.indicative_price_minor) > 0 &&
      provider?.provider_status === "active" && provider?.verification_status === "verified" &&
      category?.is_active === true && agreedProviderIds.has(offer.provider_id) &&
      starts <= currentTime && ends > currentTime;
  });
  const partnerOfferIds = new Set(eligiblePartnerRows.map((row: any) => row.offer_id));
  const localPartnerOfferIds = new Set(eligiblePartnerRows.filter((row: any) => {
    const stateCode = typeof row.state_code === "string" ? row.state_code.trim().toUpperCase() : "";
    const cityCode = typeof row.city_code === "string" ? row.city_code.trim().toLowerCase() : "";
    const stateMatches = stateCode === stateResult.data.code.toUpperCase() ||
      (!stateCode && !cityCode); // A country-wide offer must have neither state nor city restriction.
    const cityMatches = !cityCode || cityCode === "*" || !resolvedCity.slug || cityCode === resolvedCity.slug.toLowerCase() || cityCode === resolvedCity.name.toLowerCase();
    return stateMatches && cityMatches;
  }).map((row: any) => row.offer_id));

  const localMerchantAvailable = localEligibleListingIds.length > 0;
  const networkMerchantAvailable = networkEligibleListingIds.length > 0;
  const localPartnerServiceCount = localPartnerOfferIds.size;
  const networkPartnerServiceCount = partnerOfferIds.size;
  const localAvailable = localMerchantAvailable || localPartnerServiceCount > 0;
  const networkAvailable = networkMerchantAvailable || networkPartnerServiceCount > 0;
  if (!networkAvailable) {
    throw new ValidationError("Rewario does not yet have an active eligible merchant or partner redemption network in this country.");
  }

  return {
    countryCode,
    countryId: countryResult.data.id,
    stateId: stateResult.data.id,
    stateCode: stateResult.data.code,
    stateName: stateResult.data.name,
    cityId: resolvedCity.id,
    cityName: resolvedCity.name,
    citySlug: resolvedCity.slug,
    localMerchantLocationCount: localEligibleStoreIds.size,
    networkMerchantLocationCount: networkEligibleStoreIds.size,
    localPartnerServiceCount,
    networkPartnerServiceCount,
    localAvailable,
    networkAvailable,
    localEligibleListingIds,
    networkEligibleListingIds,
  };
}
