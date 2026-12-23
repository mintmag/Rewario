function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("sender can choose a published digital envelope and retain the signature default", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/gift.service.js", import.meta.url));
  assertIncludes(html, 'id="gift-envelope-options"', "envelope design chooser");
  assertIncludes(page, "renderEnvelopeOptions", "safe envelope option renderer");
  assertIncludes(page, "envelope_design_id", "selected envelope request field");
  assertIncludes(service, "list-digital-envelope-catalogue", "authenticated envelope catalogue request");
  assertIncludes(page, "Rewario Signature", "default signature envelope");
});

Deno.test("gift creation validates and snapshots the selected envelope server-side", async () => {
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-creation.ts", import.meta.url));
  const create = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  assertIncludes(parser, '"envelope_design_id"', "envelope input allow-list");
  assertIncludes(create, "resolveDigitalEnvelopeCatalogueSelection", "trusted catalogue snapshot resolver");
  assertIncludes(create, '.from("digital_envelope_designs")', "server-side envelope lookup");
  assertIncludes(create, 'design_snapshot: envelopeSnapshot ? { digital_envelope: envelopeSnapshot }', "immutable envelope snapshot storage");
});

Deno.test("recipient reveal signs only approved envelope assets and applies the chosen renderer", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/reveal-gift/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../recipient/reveal.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../js/gift-reveal.js", import.meta.url));
  assertIncludes(endpoint, "createSignedUrl", "short-lived envelope asset URLs");
  assertIncludes(endpoint, "DIGITAL_ENVELOPE_ASSET_ROLES", "approved envelope asset role allow-list");
  assertIncludes(endpoint, "design_snapshot", "saved gift design snapshot");
  assertIncludes(page, "animated-envelope__decoration", "envelope decoration layer");
  assertIncludes(script, "applyEnvelopeDesign", "recipient envelope renderer");
  assertIncludes(script, "envelope.animation", "configured envelope animation");
});
