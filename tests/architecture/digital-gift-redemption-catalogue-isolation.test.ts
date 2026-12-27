Deno.test("digital gift redemption catalogue is separate from the private Surprises supplier marketplace", async () => {
  const senderCatalogue = await Deno.readTextFile(new URL("../../supabase/functions/list-gift-redemption-catalogue/index.ts", import.meta.url));
  const recipientCatalogue = await Deno.readTextFile(new URL("../../supabase/functions/list-gift-redemption-options/index.ts", import.meta.url));
  const createGift = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  for (const source of [senderCatalogue, recipientCatalogue]) {
    if (!source.includes("marketplace_merchant_product_listings") ||
        !source.includes("partner_service_offers") ||
        !source.includes("gift_redemption_options")) {
      throw new Error("Digital gift redemption must read merchant, contracted partner and value-service catalogues.");
    }
    for (const forbidden of ["marketplace_supplier_offers","surprise_product_supplier_offers","surprise_suppliers"]) {
      if (source.includes(forbidden)) throw new Error("Digital gift catalogue must never read the Surprises supplier marketplace: " + forbidden);
    }
  }
  for (const fragment of ["gift_choice_mode", "selected_redemption_snapshot", "merchant_voucher_ng", "partner_service_ng"]) {
    if (!createGift.includes(fragment)) throw new Error("Digital restricted gift validation is missing: " + fragment);
  }
  if (!recipientCatalogue.includes('gift.gift_choice_mode === "restricted"') ||
      !recipientCatalogue.includes("snapshot.listing_id") ||
      !recipientCatalogue.includes("snapshot.offer_id")) {
    throw new Error("Recipient redemption must be restricted to the sender's server-frozen selection when required.");
  }
});
