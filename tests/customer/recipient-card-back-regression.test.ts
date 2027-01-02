import { encodeCode128B, renderCode128BBarcode } from "../../js/code128.js";

Deno.test("recipient browser Code 128 renderer produces the same standard reference checksum", () => {
  const encoded = encodeCode128B("AB");
  if (encoded.values.join(",") !== "104,33,34,102,106" || encoded.pattern.length !== 57) {
    throw new Error("Recipient barcode encoding does not match the standard Code 128-B contract.");
  }
  const svg = renderCode128BBarcode("RW-DIG-2027-ABC123");
  if (!svg.includes('aria-label="Unique Rewario gift code barcode"') || svg.includes("RW-DIG-2027-ABC123")) {
    throw new Error("Recipient card back exposes the raw reference or lacks its barcode.");
  }
});

Deno.test("recipient card includes front, inside and private back surfaces with controls", async () => {
  const html = await Deno.readTextFile("recipient/reveal.html");
  const js = await Deno.readTextFile("js/gift-reveal.js");
  for (const id of ["revealed-card-front-artwork", "revealed-card-inside-artwork", "revealed-card-back-artwork", "revealed-card-view-back", "revealed-card-view-inside"]) {
    if (!html.includes('id="' + id + '"')) throw new Error("Missing recipient card surface control: " + id);
  }
  if (!js.includes('renderCode128BBarcode(gift.gift_reference') ||
      !js.includes('portraitCard.dataset.cardState = "back"') ||
      !js.includes('portraitCard.dataset.cardState = "open"')) {
    throw new Error("Recipient card back/inside transitions are not wired.");
  }
});
