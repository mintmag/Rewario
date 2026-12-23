function assertIncludes(source, value, label) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("Rewario Surprises order page keeps customer details private and registers the PWA", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  assertIncludes(html, '<meta name="robots" content="noindex,nofollow,noarchive">', "private page indexing policy");
  assertIncludes(html, '<link rel="manifest" href="/manifest.json">', "web app manifest");
  assertIncludes(html, '<script type="module" src="/js/pwa.js"></script>', "PWA registration");
  assertIncludes(html, 'id="surprise-order-form"', "physical card order form");
});

Deno.test("Rewario Surprises keeps card-only gifting and recipient delivery details available", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  assertIncludes(html, "the card itself can be your entire surprise", "card-only service");
  assertIncludes(html, 'name="recipientPhone"', "recipient phone");
  assertIncludes(html, 'name="deliveryState"', "delivery state");
  assertIncludes(html, 'name="deliveryCity"', "delivery city");
  assertIncludes(html, 'name="deliveryAddress"', "delivery address");
  assertIncludes(html, 'name="recipientWhatsapp"', "separate WhatsApp contact");
});

Deno.test("Rewario Surprises requires recipient permission for advance contact", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../customer/surprises/surprises.js", import.meta.url));
  assertIncludes(html, 'name="recipientContactAuthorised"', "recipient contact consent");
  assertIncludes(script, "Please confirm the recipient has authorised a pre-delivery call", "consent validation");
});


Deno.test("physical surprise card selection includes front, inside and back live previews", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../customer/surprises/surprises.js", import.meta.url));
  const css = await Deno.readTextFile(new URL("../../css/surprises.css", import.meta.url));
  for (const view of ["front", "inside", "back"]) {
    if (!html.includes('data-card-view="' + view + '"') || !css.includes(".surprise-card-mockup__" + view)) {
      throw new Error("Missing physical card preview side: " + view);
    }
  }
  if (!js.includes("updateCardPreview") || !js.includes("previewMessageInput")) {
    throw new Error("Card preview must update when the sender edits their message.");
  }
  if (!html.includes("final print proof for your approval")) {
    throw new Error("The preview must be clearly distinguished from the final print proof.");
  }
});
