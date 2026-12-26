function assertIncludes(source: string, value: string, label: string) {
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

Deno.test("physical Surprise sender can compare production-ready paper, finish and size options", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../customer/surprises/surprises.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/surprise.service.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/create-surprise-order/index.ts", import.meta.url));
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/surprise-creation.ts", import.meta.url));
  if (!html.includes('id="surprise-print-options"') || !js.includes("renderPrintOptions")) throw new Error("Print option chooser is missing.");
  if (!js.includes("paper_type") || !js.includes("paper_weight_gsm") || !js.includes("size?.label")) throw new Error("Print option comparison omits material or size details.");
  if (!service.includes("print_option_id: input.printOptionId")) throw new Error("Selected print option is not sent with the order draft.");
  if (!parser.includes('"print_option_id"') || !endpoint.includes('is_temporarily_unavailable') || !endpoint.includes('production_ready')) throw new Error("Server-side print availability checks are missing.");
  if (!endpoint.includes("print_option: selectedPrintOption")) throw new Error("The chosen print specification is not snapshotted on the order.");
});

Deno.test("physical card quotes require the approved price rule for the exact selected print option", async () => {
  const quote = await Deno.readTextFile(new URL("../../supabase/functions/calculate-order-price/index.ts", import.meta.url));
  const admin = await Deno.readTextFile(new URL("../../admin/pricing/index.html", import.meta.url));
  if (!quote.includes("card_personalisation_snapshot") || !quote.includes("SURPRISE_PRINT_") || !quote.includes("rule.rule_code !== requiredPrintRuleCode")) {
    throw new Error("Quote calculation must select the rule mapped to the chosen print option.");
  }
  if (!quote.includes("SURPRISE_PRINT_OPTION_PRICE_NOT_CONFIGURED") || !quote.includes("is_temporarily_unavailable")) {
    throw new Error("Quotes must fail closed when a print option is unavailable or has no approved price.");
  }
  if (!admin.includes("SURPRISE_PRINT_OPTION_CODE")) throw new Error("Admin pricing instructions must document the print-option price rule convention.");
});


Deno.test("Surprises delivery date is calculated by Rewario and cannot be selected by the sender", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../customer/surprises/surprises.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/surprise.service.js", import.meta.url));
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/surprise-creation.ts", import.meta.url));
  const create = await Deno.readTextFile(new URL("../../supabase/functions/create-surprise-order/index.ts", import.meta.url));
  if (html.includes('name="preferredDeliveryDate"') || html.includes('id="surprise-date"')) {
    throw new Error("Customer must not choose a physical delivery date.");
  }
  if (!html.includes("Delivery timing is arranged by Rewario") || !html.includes("estimated delivery window")) {
    throw new Error("Checkout must explain system-calculated delivery timing.");
  }
  for (const source of [script, service, parser, create]) {
    if (source.includes("preferredDeliveryDate") || source.includes("preferred_delivery_date")) {
      throw new Error("Customer-selected delivery dates must not be passed to the backend.");
    }
  }
});
