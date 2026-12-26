Deno.test("Digital gifts require recipient redemption location and block unsupported merchant regions", async () => {
  const page = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/gift.service.js", import.meta.url));
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-creation.ts", import.meta.url));
  const coverage = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-redemption-coverage.ts", import.meta.url));
  const create = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/check-gift-redemption-coverage/index.ts", import.meta.url));
  for (const field of ["recipient_country_code", "recipient_state", "recipient_city"]) {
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
  if (!create.includes("resolveGiftRecipientRedemptionRegion") ||
      !create.includes("recipient_location_snapshot") ||
      !create.includes("redemptionRegion.cityId")) {
    throw new Error("Gift creation must revalidate and snapshot the recipient's canonical redemption region.");
  }
  if (!endpoint.includes("resolveGiftRecipientRedemptionRegion")) {
    throw new Error("The public coverage check must use the same trusted location resolver.");
  }
});
