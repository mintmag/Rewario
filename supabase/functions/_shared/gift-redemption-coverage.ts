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
  eligibleMerchantLocationCount: number;
  eligibleListingIds: string[];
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
 * country/state/city registry and require a fresh, gift-eligible merchant
 * listing at an active, verified, contracted store in that exact city.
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

  const storeResult = await service.from("marketplace_merchant_stores")
    .select("id,merchant:marketplace_merchants!inner(merchant_status,verification_status,agreement_status)")
    .eq("city_id", cityResult.data.id).eq("store_status", "active")
    .eq("merchant.merchant_status", "active")
    .eq("merchant.verification_status", "verified")
    .eq("merchant.agreement_status", "signed")
    .limit(200);
  if (storeResult.error) throw new Error("Rewario could not verify merchant coverage for this recipient location.");
  const storeIds = (storeResult.data ?? []).map((row: any) => row.id).filter((id: unknown): id is string => typeof id === "string");
  if (!storeIds.length) {
    throw new ValidationError("We do not currently have an active, verified Rewario redemption merchant in " +
      cityResult.data.name + ", " + stateResult.data.name + ". You can send this gift when merchant coverage becomes available there.");
  }

  const freshness = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date().toISOString();
  const listingResult = await service.from("marketplace_merchant_product_listings")
    .select("id,store_id,product:marketplace_products!inner(product_status,is_gift_eligible)")
    .in("store_id", storeIds)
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
  const eligibleListingIds = (listingResult.data ?? []).map((row: any) => row.id).filter((id: unknown): id is string => typeof id === "string");
  const eligibleStoreIds = new Set((listingResult.data ?? []).map((row: any) => row.store_id).filter((id: unknown): id is string => typeof id === "string"));
  if (!eligibleListingIds.length) {
    throw new ValidationError("We do not currently have a merchant in " + cityResult.data.name +
      ", " + stateResult.data.name + " with a current gift-eligible product listing. Please choose another recipient location.");
  }

  return {
    countryCode,
    countryId: countryResult.data.id,
    stateId: stateResult.data.id,
    stateCode: stateResult.data.code,
    stateName: stateResult.data.name,
    cityId: cityResult.data.id,
    cityName: cityResult.data.name,
    citySlug: cityResult.data.slug,
    eligibleMerchantLocationCount: eligibleStoreIds.size,
    eligibleListingIds,
  };
}
