function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}
function assertExcludes(source: string, value: string, label: string) {
  if (source.includes(value)) throw new Error(label + ": must not contain " + value);
}

Deno.test("consumer sender sees the permanent Rewario Signature envelope identity", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const landing = await Deno.readTextFile(new URL("../../index.html", import.meta.url));
  const signatureArtwork = await Deno.readTextFile(new URL("../../assets/images/brand/signature-envelope.svg", import.meta.url));
  const seal = await Deno.readTextFile(new URL("../../assets/images/brand/envelope-seal.svg", import.meta.url));
  const catalogueApi = await Deno.readTextFile(new URL("../../supabase/functions/list-digital-envelope-catalogue/index.ts", import.meta.url));
  assertIncludes(html, "Every Rewario Gift arrives in the unmistakable Rewario envelope", "Rewario brand promise");
  assertIncludes(html, "/assets/images/brand/signature-envelope.svg", "complete Rewario Signature envelope in gift composer");
  assertIncludes(signatureArtwork, "wax-style seal bearing the official integrated Rewario ribbon-R symbol", "integrated ribbon-R seal in the complete envelope artwork");
  assertIncludes(landing, "/assets/images/brand/envelope-seal.svg", "exact integrated ribbon-R seal on landing envelope");
  assertIncludes(seal, "official integrated Rewario ribbon-R symbol", "canonical Rewario wax seal artwork");
  assertIncludes(catalogueApi, "authorization.isSuperAdmin", "alternate envelope catalogue preview restricted to Super Admin");
  assertIncludes(catalogueApi, "SUPER_ADMIN_REQUIRED", "consumer cannot access alternate envelope designs");
  assertIncludes(html, "Corporate gifting has a separate approved branding option", "corporate-only exception");
  assertExcludes(html, 'id="gift-envelope-options"', "customer envelope chooser");
  assertExcludes(page, "listDigitalEnvelopeCatalogue", "customer catalogue selector");
  assertExcludes(page, "envelope_design_id", "customer-selected envelope request field");
});

Deno.test("consumer gift API cannot accept or persist a customer-selected envelope", async () => {
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-creation.ts", import.meta.url));
  const create = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  assertExcludes(parser, '"envelope_design_id"', "consumer envelope request allow-list");
  assertIncludes(create, "Consumer Digital Gifts always use the Rewario Signature envelope", "server-side brand lock");
  assertIncludes(create, "const envelopeSnapshot: Record<string, unknown> | null = null", "signature envelope fallback");
});

Deno.test("recipient reveal retains the saved envelope renderer and signed asset protections", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/reveal-gift/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../recipient/reveal.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../js/gift-reveal.js", import.meta.url));
  assertIncludes(endpoint, "createSignedUrl", "short-lived envelope asset URLs");
  assertIncludes(endpoint, "DIGITAL_ENVELOPE_ASSET_ROLES", "approved envelope asset role allow-list");
  assertIncludes(endpoint, "design_snapshot", "saved gift design snapshot");
  assertIncludes(page, "animated-envelope__decoration", "envelope decoration layer");
  assertIncludes(script, "applyEnvelopeDesign", "recipient envelope renderer");
  assertIncludes(script, "renderer.animation", "configured envelope animation");
});
