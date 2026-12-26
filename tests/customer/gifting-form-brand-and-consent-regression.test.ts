Deno.test("Digital Gift requires both recipient phone channels, a personal message and a card design", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  for (const fragment of [
    'name="recipient_sms_phone"',
    'name="recipient_whatsapp_phone"',
    'name="sender_message"',
    'name="design_id"',
    'required',
  ]) if (!html.includes(fragment)) throw new Error("Digital Gift form is missing required field: " + fragment);
  if (!js.includes("Choose a Rewario card design before continuing.")) throw new Error("Digital Gift must require a selected inner-card design.");
  if (!html.includes('id="gift-media-sharing-consent"') || html.includes('id="gift-media-sharing-consent" required')) {
    throw new Error("Media consent must be requested only when a media attachment is actually included.");
  }
});

Deno.test("physical Surprises always include a card and never accept a cash amount or envelope selection", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../customer/surprises/surprises.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/surprise.service.js", import.meta.url));
  if (!html.includes("physical Rewario card") && !html.includes("physical Rewario Card")) {
    throw new Error("Surprises page must state that the physical Rewario card is compulsory.");
  }
  if (html.includes('name="amount"') || html.includes('id="surprise-amount"')) {
    throw new Error("Surprises must not contain a cash amount input.");
  }
  if (html.includes("envelope_design_id") || html.includes("envelope-design")) {
    throw new Error("Personal physical Surprises must not offer envelope selection.");
  }
  if (!js.includes("cardDesignId") || !js.includes("printOptionId") || !service.includes("product_plus_card")) {
    throw new Error("Surprises must capture card design and print preference and keep products optional additions.");
  }
});

Deno.test("mobile media-consent checkbox and text stay within their parent card", async () => {
  const gifts = await Deno.readTextFile(new URL("../../css/gifts.css", import.meta.url));
  const surprises = await Deno.readTextFile(new URL("../../css/surprises.css", import.meta.url));
  for (const [source, selector] of [[gifts, ".consent-row"], [surprises, ".surprise-check"]]) {
    if (!source.includes(selector + "{") || !source.includes("grid-template-columns:1.25rem minmax(0,1fr)") && !source.includes("grid-template-columns:1.2rem minmax(0,1fr)")) {
      throw new Error("Consent controls must use a bounded responsive two-column grid.");
    }
    if (!source.includes("overflow-wrap:anywhere") || !source.includes("min-width:0")) {
      throw new Error("Consent text must wrap inside the card without horizontal overflow.");
    }
  }
});
