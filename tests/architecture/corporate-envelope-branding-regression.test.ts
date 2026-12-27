Deno.test("corporate card co-branding is optional, approved-profile-only and Rewario-locked", async () => {
  const page = await Deno.readTextFile(new URL("../../customer/corporate/index.html", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../customer/corporate/corporate.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/corporate.service.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/corporate-campaigns/index.ts", import.meta.url));
  const workspace = await Deno.readTextFile(new URL("../../supabase/functions/corporate-workspace/index.ts", import.meta.url));

  for (const fragment of ["campaign-brand-card", "The Rewario logo is compulsory and must appear on the back of corporate cards"]) {
    if (!page.includes(fragment)) throw new Error("Corporate card branding UI is missing: " + fragment);
  }
  if (!page.includes("Digital Value Gift Cards") || !page.includes("Rewario Surprises") ||
      !page.includes("corporate-digital-card-design") || !page.includes("corporate-physical-card-design")) {
    throw new Error("Corporate workspace must offer both digital and physical gifting with separate card designs.");
  }
  if (!ui.includes("corporateCardBrandingEnabled:brandCard.checked")) throw new Error("Corporate campaign UI must submit the optional card branding preference.");
  if (!service.includes("corporate_card_branding_enabled") ||
      !service.includes("digital_card_design_id") || !service.includes("physical_card_design_id")) {
    throw new Error("Corporate service must send the card branding and selected card designs.");
  }
  for (const fragment of [
    "corporate_card_branding_enabled",
    "corporate_card_branding",
    "corporate_brand_profiles",
    "approved_at",
    "rewario_identity_required: true",
    "rewario_logo_required: true",
    'rewario_logo_placement: "back"',
    "card_designs",
    "digitalCardDesignId",
    "physicalCardDesignId",
  ]) {
    if (!endpoint.includes(fragment)) throw new Error("Corporate server-side card branding gate is missing: " + fragment);
  }
  if (!endpoint.includes("delete (publicCampaign as Record<string, unknown>).campaign_settings")) {
    throw new Error("Private corporate brand snapshot must not be returned to the customer.");
  }
  if (!workspace.includes("const { campaign_settings: _privateSettings, ...safeCampaign } = campaign")) {
    throw new Error("Corporate workspace must not expose private brand snapshot storage paths.");
  }
});
