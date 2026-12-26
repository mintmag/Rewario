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
  if (!create.includes("resolveGiftRecipientRedemptionRegion") ||
      !create.includes("recipient_location_snapshot") ||
      !create.includes("eligible_partner_services: redemptionRegion.localPartnerServiceCount") ||
      !create.includes("network_partner_services: redemptionRegion.networkPartnerServiceCount") ||
      !create.includes("networkEligibleListingIds") ||
      !create.includes("recipientLocationAcknowledged")) {
    throw new Error("Gift creation must revalidate and snapshot the recipient's canonical redemption region.");
  }
  if (!page.includes("recipient_location_acknowledged") || !script.includes("locationAckWrap") ||
      !catalogue.includes("network_available: region.networkAvailable")) {
    throw new Error("Local coverage gaps must be disclosed and acknowledged without restricting the network catalogue.");
  }
  if (!endpoint.includes("resolveGiftRecipientRedemptionRegion") || !endpoint.includes("network_available")) {
    throw new Error("The public coverage check must use the same trusted location resolver.");
  }
});
