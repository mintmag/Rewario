import { assertStringIncludes, assertStringExcludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("trusted signature-card renderer requires its private worker credential", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/render-signature-card/index.ts", import.meta.url));
  assertStringIncludes(source, "REWARIO_CARD_RENDERER_SECRET");
  assertStringIncludes(source, "x-rewario-card-renderer");
  assertStringIncludes(source, "secretMatches(supplied, expected)");
  assertStringIncludes(source, "Cache-Control");
  assertStringIncludes(source, "no-store");
});

Deno.test("trusted renderer obtains portraits only through the audited access endpoint", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/render-signature-card/index.ts", import.meta.url));
  assertStringIncludes(source, "/functions/v1/issue-recipient-portrait-render-access");
  assertStringIncludes(source, "RECIPIENT_PORTRAIT_RENDERER_SECRET");
  assertStringIncludes(source, "x-rewario-portrait-renderer");
  assertStringIncludes(source, "redirect: \"error\"");
  assertStringIncludes(source, '!== "RIFF"');
  assertStringIncludes(source, '!== "WEBP"');
  assertStringExcludes(source, "createSignedUrl(");
});

Deno.test("trusted renderer embeds only the selected brand artwork and emits a no-store SVG", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/render-signature-card/index.ts", import.meta.url));
  assertStringIncludes(source, "REWARIO_PUBLIC_ORIGIN");
  assertStringIncludes(source, "fetchBrandArtwork");
  assertStringIncludes(source, "data:image/svg+xml;base64,");
  assertStringIncludes(source, 'Content-Type": "image/svg+xml; charset=utf-8"');
  assertStringIncludes(source, "default-src 'none'; img-src data:");
});

Deno.test("corporate card rendering loads only the approved company logo and retains Rewario back identity", async () => {
  const renderer = await Deno.readTextFile(new URL("../../supabase/functions/render-signature-card/index.ts", import.meta.url));
  const compositor = await Deno.readTextFile(new URL("../../supabase/functions/_shared/signature-card-compositor.ts", import.meta.url));
  for (const fragment of [
    "campaign_id",
    "corporate_card_branding",
    "brand_profile_snapshot",
    "rewario_logo_placement",
    "campaignDesign.id !== designId",
    "logo_storage_bucket",
    "logo_storage_path",
    "corporateLogoDataUri",
  ]) {
    if (!renderer.includes(fragment)) throw new Error("Corporate card renderer is missing safeguard: " + fragment);
  }
  if (!compositor.includes("safeCorporateLogoDataUri") ||
      !compositor.includes("rewario-signature-card-back.svg")) {
    throw new Error("Corporate logo must be safe and the Rewario back artwork must remain fixed.");
  }
});
