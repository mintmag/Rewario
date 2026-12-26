Deno.test("Digital gifts report local merchant coverage while preserving network-wide redemption", async () => {
  const page = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/gift.service.js", import.meta.url));
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-creation.ts", import.meta.url));
  const coverage = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-redemption-coverage.ts", import.meta.url));
  const create = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/check-gift-redemption-coverage/index.ts", import.meta.url));
  const catalogue = await Deno.readTextFile(new URL("../../supabase/functions/list-gift-redemption-catalogue/index.ts", import.meta.url));
  for (const field of ["recipient_country_code", "recipient_state", "recipient_city", "recipient_location_acknowledged"]) {
    if (!page.includes('name="' + field + '"') || !parser.includes('"' + field + '"')) {
      throw new Error("Missing recipient redemption location field: " + field);
    }
  }
  if (!script.includes("checkGiftRedemptionCoverage") || !service.includes("check-gift-redemption-coverage")) {
    throw new Error("Customer flow must check merchant coverage before saving a gift.");
  }
  if (!coverage.includes("marketplace_merchant_stores") ||
      !coverage.includes("marketplace_merchant_product_listings") ||
      !coverage.includes("verification_status") ||
      !coverage.includes("agreement_status") ||
      !coverage.includes("price_checked_at") ||
      !coverage.includes("availability_checked_at")) {
    throw new Error("Coverage must require active, verified, contracted merchants with fresh gift-eligible listings.");
  }
  if (!coverage.includes("partner_service_offer_availability") ||
      !coverage.includes("partner_service_agreements") ||
      !coverage.includes("localPartnerServiceCount") ||
      !coverage.includes("networkPartnerServiceCount") ||
      !coverage.includes("(!stateCode && !cityCode)") ||
      !endpoint.includes("eligible_partner_services")) {
    throw new Error("Local and network coverage must include active, verified and contracted partner services as well as merchant locations.");
  }
  if (!coverage.includes("localAvailable") || !coverage.includes("networkAvailable") ||
      !coverage.includes("networkEligibleListingIds")) {
    throw new Error("Coverage must distinguish recipient-city availability from network-wide redemption.");
  }
  if (!coverage.includes("City is useful for nearby branch discovery, but it is not a customer-facing") ||
      !coverage.includes("cityId: string | null") || !coverage.includes("resolvedCity.id")) {
    throw new Error("An unlisted town must inherit the state network; city directory membership cannot block digital gift creation.");
  }
  if (!create.includes("resolveGiftRecipientRedemptionRegion") ||
      !create.includes("recipient_location_snapshot") ||
      !create.includes("eligible_partner_services: redemptionRegion.localPartnerServiceCount") ||
      !create.includes("network_partner_services: redemptionRegion.networkPartnerServiceCount") ||
      !create.includes("networkEligibleListingIds") ||
      !create.includes("Local branch coverage is advisory only") ||
      create.includes("if (!redemptionRegion.localAvailable && !input.recipientLocationAcknowledged)")) {
    throw new Error("Gift creation must revalidate and snapshot the recipient's canonical redemption region.");
  }
  if (!page.includes("recipient_location_acknowledged") || !script.includes("locationAckWrap") ||
      !catalogue.includes("network_available: region.networkAvailable")) {
    throw new Error("Local coverage gaps must be disclosed and acknowledged without restricting the network catalogue.");
  }
  if (!endpoint.includes("resolveGiftRecipientRedemptionRegion") ||
      !endpoint.includes("available: region.networkAvailable") ||
      !endpoint.includes("local_available: region.localAvailable") ||
      !endpoint.includes("network_available")) {
    throw new Error("The public coverage check must use network availability while reporting nearby coverage separately.");
  }
  if (!coverage.includes('cityCode === "*"') ||
      !coverage.includes("!resolvedCity.slug")) {
    throw new Error("Statewide partner availability must not depend on a city directory match.");
  }
});


Deno.test("restricted physical product gifts lock merchant, product and price while allowing same-merchant branches", async () => {
  const create = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  const options = await Deno.readTextFile(new URL("../../supabase/functions/list-gift-redemption-options/index.ts", import.meta.url));
  const order = await Deno.readTextFile(new URL("../../supabase/functions/create-gift-redemption-order/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const catalogue = await Deno.readTextFile(new URL("../../supabase/functions/list-gift-redemption-catalogue/index.ts", import.meta.url));

  for (const field of ["product_id: listing.product_id", "variant_id: listing.variant_id ?? null", "merchant_id: merchant.id", "retail_price_minor: String(listing.retail_price_minor)", "same_merchant_product_variant_at_committed_price", "variant_name: selectedVariant?.variant_name"]) {
    if (!create.includes(field)) throw new Error("Restricted product snapshot is missing " + field);
  }
  if (!options.includes('query = query.eq("product_id", String(snapshot.product_id || ""))') ||
      !options.includes('.eq("retail_price_minor", String(snapshot.retail_price_minor || ""))') ||
      !options.includes('.eq("store.merchant.id", String(snapshot.merchant_id || ""))') ||
      !options.includes('query.eq("variant_id", String(snapshot.variant_id))') ||
      !options.includes('query.is("variant_id", null)') ||
      !options.includes("variant_name: mode === \"restricted\" ? snapshot.variant_name ?? null : null") ||
      !options.includes("row.merchant_id === snapshot.merchant_id")) {
    throw new Error("Recipient must see only the same product, same merchant and committed price across eligible branches.");
  }
  if (!options.includes("city_name: city?.name") || !options.includes("store_address: store?.address_line_1")) {
    throw new Error("Recipient branch choices must include real location details.");
  }
  if (!order.includes("selectedListing?.product_id !== snapshot.product_id") ||
      !order.includes("(selectedListing?.variant_id ?? null) !== (snapshot.variant_id ?? null)") ||
      !order.includes("variantResult.error || !variantResult.data") ||
      !order.includes("selectedMerchant?.id !== snapshot.merchant_id") ||
      !order.includes('BigInt(String(snapshot.retail_price_minor || "0")) !== BigInt(input.amountMinor)') ||
      order.includes("snapshot.listing_id !== listingId")) {
    throw new Error("Redemption order must enforce the original merchant and committed price without locking one branch.");
  }
  if (!catalogue.includes("marketplace_product_variants") ||
      !catalogue.includes("variant_name: row.variant_id ? activeVariants.get(row.variant_id)?.variant_name ?? null : null") ||
      !script.includes("item.variant_name")) {
    throw new Error("Sender catalogue must disclose the exact active product variant before purchase.");
  }
  if (!page.includes("locked to the selected merchant and committed price") ||
      !script.includes("eligible participating branch of this same merchant")) {
    throw new Error("Sender-facing copy must explain merchant-locked product redemption.");
  }
});
