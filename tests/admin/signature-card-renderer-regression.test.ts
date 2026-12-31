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

Deno.test("trusted renderer accepts only a validated structured Card Studio design", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/render-signature-card/index.ts", import.meta.url));
  const compositor = await Deno.readTextFile(new URL("../../supabase/functions/_shared/signature-card-compositor.ts", import.meta.url));
  assertStringIncludes(source, '"card_design"');
  assertStringIncludes(source, "cardDesign,");
  assertStringIncludes(compositor, "composeDesignOrnaments");
  assertStringIncludes(compositor, "DESIGN_PALETTES");
});


Deno.test("trusted renderer forwards the validated design into the SVG compositor", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/render-signature-card/index.ts", import.meta.url));
  const compositor = await Deno.readTextFile(new URL("../../supabase/functions/_shared/signature-card-compositor.ts", import.meta.url));
  assertStringIncludes(source, '"gift_value_label", "remaining_value_label", "card_design"');
  assertStringIncludes(source, "cardDesign,");
  assertStringIncludes(compositor, "cardDesign?: SignatureCardDesign | null");
  assertStringIncludes(compositor, "composeDesignOrnaments(input.cardDesign, input.side)");
  assertStringExcludes(compositor, "const nodes: string[] = [composeDesignOrnaments(input.cardDesign, input.side)];\n  nodes.push");
});

Deno.test("physical print proof maps stored design fields to the renderer contract", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/generate-physical-card-proof/index.ts", import.meta.url));
  assertStringIncludes(source, "const savedDesign = job.order?.card_personalisation_snapshot?.card_design;");
  assertStringIncludes(source, "heart_placement: savedDesign.heartPlacement ?? savedDesign.heart_placement");
  assertStringIncludes(source, "heart_count: savedDesign.heartCount ?? savedDesign.heart_count");
  assertStringIncludes(source, "rose_count: savedDesign.roseCount ?? savedDesign.rose_count");
  assertStringIncludes(source, "card_design: side === \"front\" || side === \"inside\" ? rendererCardDesign : null");
});
