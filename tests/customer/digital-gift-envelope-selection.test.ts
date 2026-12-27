function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}
function assertExcludes(source: string, value: string, label: string) {
  if (source.includes(value)) throw new Error(label + ": must not contain " + value);
}

Deno.test("personal Digital Gifts use the fixed Rewario Signature envelope and selectable inner-card designs", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const landing = await Deno.readTextFile(new URL("../../index.html", import.meta.url));
  const envelope = await Deno.readTextFile(new URL("../../assets/images/brand/signature-envelope-closed.svg", import.meta.url));
  const seal = await Deno.readTextFile(new URL("../../assets/images/brand/envelope-seal.svg", import.meta.url));
  const catalogueApi = await Deno.readTextFile(new URL("../../supabase/functions/list-digital-envelope-catalogue/index.ts", import.meta.url));
  assertIncludes(html, "/assets/images/brand/signature-envelope-closed.svg", "fixed signature envelope in composer");
  assertIncludes(html, "integrated ribbon-R seal", "fixed signature seal in composer");
  assertIncludes(html, "gift-card-designs", "separate inner-card design catalogue");
  assertIncludes(envelope, "official Rewario deep burgundy envelope", "official signature envelope artwork");
  assertIncludes(envelope, 'viewBox="0 0 1152 864"', "approved landscape envelope composition");
  assertIncludes(envelope, "Sculpted satin bow", "signature gold ribbon bow");
  assertIncludes(envelope, "Thoughtfully given. Freely chosen.", "official envelope brand line");
  assertIncludes(seal, "official integrated Rewario ribbon-R symbol", "canonical Rewario seal artwork");
  assertIncludes(landing, "/assets/images/brand/envelope-seal.svg", "exact integrated ribbon-R seal on landing envelope");
  assertIncludes(catalogueApi, "authorization.isSuperAdmin", "alternate envelope catalogue restricted to Super Admin");
  assertIncludes(catalogueApi, "SUPER_ADMIN_REQUIRED", "consumer cannot access alternate envelope designs");
  assertExcludes(html, 'id="gift-envelope-options"', "customer envelope chooser");
  assertExcludes(page, "listDigitalEnvelopeCatalogue", "customer envelope catalogue selector");
  assertExcludes(page, "envelope_design_id", "customer-selected envelope request field");
});

Deno.test("consumer gift API snapshots the fixed Signature envelope and validates the selected inner-card design", async () => {
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-creation.ts", import.meta.url));
  const create = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  assertExcludes(parser, '"envelope_design_id"', "consumer envelope request allow-list");
  assertIncludes(create, "Consumer Digital Gifts always use the Rewario Signature envelope", "server-side brand lock");
  assertIncludes(create, 'design_code: "rewario_signature"', "fixed signature envelope snapshot");
  assertIncludes(create, "customer_selectable: false", "fixed envelope cannot be changed");
  assertIncludes(create, "selectedCardDesign.id", "server-validated inner-card design snapshot");
});

Deno.test("recipient reveal retains the saved envelope renderer and selected card design snapshot", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/reveal-gift/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../recipient/reveal.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../js/gift-reveal.js", import.meta.url));
  assertIncludes(endpoint, "createSignedUrl", "short-lived envelope asset URLs");
  assertIncludes(endpoint, "DIGITAL_ENVELOPE_ASSET_ROLES", "approved envelope asset role allow-list");
  assertIncludes(endpoint, "design_snapshot", "saved gift design snapshot");
  assertIncludes(endpoint, "card_design: cardDesign", "selected card design returned to recipient");
  assertIncludes(endpoint, 'snapshot.design_code === "rewario_signature"', "built-in Rewario Signature envelope fallback");
  assertIncludes(endpoint, "/assets/images/brand/signature-envelope-closed.svg", "official Signature envelope artwork");
  assertIncludes(endpoint, "/assets/images/brand/envelope-seal.svg", "official integrated Rewario seal artwork");
  assertIncludes(page, "animated-envelope__decoration", "envelope decoration layer");
  assertIncludes(script, "applyEnvelopeDesign", "recipient envelope renderer");
  assertIncludes(script, "applyInnerCardDesign", "recipient selected card renderer");
});


Deno.test("gift choice controls initialise only after their bindings are declared", async () => {
  const page = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const declaration = page.indexOf('const giftChoiceRadios =');
  const initialisation = page.indexOf('syncGiftChoiceMode();');
  if (declaration < 0 || initialisation < 0 || initialisation < declaration) {
    throw new Error("Gift choice controls must be declared before their initial synchronisation.");
  }
});
