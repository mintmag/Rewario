Deno.test("corporate campaign branding is optional, approved-profile-only and Rewario-locked", async () => {
  const page = await Deno.readTextFile(new URL("../../customer/corporate/index.html", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../customer/corporate/corporate.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/corporate.service.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/corporate-campaigns/index.ts", import.meta.url));
  const workspace = await Deno.readTextFile(new URL("../../supabase/functions/corporate-workspace/index.ts", import.meta.url));

  for (const fragment of ["campaign-brand-envelope", "The Rewario logo and branding can never be removed or replaced"]) {
    if (!page.includes(fragment)) throw new Error("Corporate branding UI is missing: " + fragment);
  }
  if (!ui.includes("corporateEnvelopeBrandingEnabled:brandEnvelope.checked")) throw new Error("Corporate campaign UI must submit the optional branding preference.");
  if (!service.includes("corporate_envelope_branding_enabled")) throw new Error("Corporate service must send the branding preference.");
  for (const fragment of [
    "corporate_envelope_branding_enabled",
    "service === \"physical_surprises\"",
    "corporate_brand_profiles",
    "approved_at",
    "rewario_identity_required: true",
    "rewario_logo_required: true",
  ]) {
    if (!endpoint.includes(fragment)) throw new Error("Corporate server-side branding gate is missing: " + fragment);
  }
  if (!endpoint.includes("delete (publicCampaign as Record<string, unknown>).campaign_settings")) {
    throw new Error("Private corporate brand snapshot must not be returned to the customer.");
  }
  if (!workspace.includes("const { campaign_settings: _privateSettings, ...safeCampaign } = campaign")) {
    throw new Error("Corporate workspace must not expose private brand snapshot storage paths.");
  }
});
