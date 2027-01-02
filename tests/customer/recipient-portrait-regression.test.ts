function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("recipient portrait is optional in both digital and physical card journeys", async () => {
  const digital = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const physical = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  for (const [source, label] of [[digital, "digital gift"], [physical, "physical card"]]) {
    assertIncludes(source, 'type="file" accept="image/jpeg,image/png,image/webp"', label + " optional portrait picker");
    assertIncludes(source, 'value="framed"', label + " portrait style presets");
    assertIncludes(source, "No recipient photo selected. This is optional.", label + " optional default");
    assertIncludes(source, "Remove photo", label + " removal control");
  }
});

Deno.test("portrait preview validates real image types, size and dimensions without uploading", async () => {
  const service = await Deno.readTextFile(new URL("../../js/services/recipient-portrait.service.js", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../js/recipient-portrait-ui.js", import.meta.url));
  assertIncludes(service, 'new Set(["image/jpeg", "image/png", "image/webp"])', "image type allow-list");
  assertIncludes(service, "8 * 1024 * 1024", "8 MB upload ceiling");
  assertIncludes(service, "createImageBitmap(file)", "actual image decoding");
  assertIncludes(service, "MIN_DIMENSION = 320", "minimum image dimensions");
  assertIncludes(service, "PRINT_RECOMMENDED_SHORT_EDGE = 1200", "print resolution advisory");
  assertIncludes(service, "URL.createObjectURL", "local preview URL lifecycle");
  assertIncludes(service, "URL.revokeObjectURL", "preview cleanup");
  if (ui.includes("fetch(") || ui.includes("upload")) throw new Error("Portrait preview component must not upload files; upload is orchestrated after a server draft exists.");
});

Deno.test("both card journeys require photo permission only when a portrait is selected", async () => {
  const digital = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const physical = await Deno.readTextFile(new URL("../../customer/surprises/surprises.js", import.meta.url));
  assertIncludes(digital, "recipientPortrait.hasPhoto() && !recipientPortrait.hasPermission()", "photo permission is required only when a photo is selected");
  assertIncludes(digital, "uploadRecipientPortrait", "digital secure portrait upload");
  assertIncludes(digital, '"digital_gift"', "digital gift upload context");
  assertIncludes(physical, "recipientPortrait.hasPermission()", "physical photo permission gate");
  assertIncludes(physical, "uploadRecipientPortrait", "physical secure portrait upload");
  assertIncludes(physical, '"physical_surprise"', "physical card upload context");
  assertIncludes(digital, "bindRecipientPortrait", "digital portrait UI binding");
  assertIncludes(physical, "bindRecipientPortrait", "physical portrait UI binding");
  if (digital.includes("recipient_portrait_url") || physical.includes("recipient_portrait_url")) {
    throw new Error("Client must not invent or persist public portrait URLs.");
  }
});

Deno.test("failed recipient portrait uploads can be retried without recreating the gift or card order", async () => {
  const digitalHtml = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const digitalJs = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const physicalJs = await Deno.readTextFile(new URL("../../customer/surprises/surprises.js", import.meta.url));
  assertIncludes(digitalHtml, 'id="pending-gift-portrait-retry"', "digital portrait retry control");
  assertIncludes(digitalJs, "attachCurrentPortrait(pendingMediaGiftId)", "digital retry reuses saved gift id");
  assertIncludes(digitalJs, "recipientPortrait.getFile()", "digital retry reuses selected file");
  assertIncludes(physicalJs, "attachSurprisePortrait(order.order_id", "physical retry reuses saved order id");
  assertIncludes(physicalJs, 'portraitRetry.textContent = "Retry recipient photo upload"', "physical retry control");
});


Deno.test("recipient reveal renders the landscape card spread with the approved recipient portrait", async () => {
  const media = await Deno.readTextFile(new URL("../../supabase/functions/recipient-gift-media/index.ts", import.meta.url));
  const reveal = await Deno.readTextFile(new URL("../../supabase/functions/reveal-gift/index.ts", import.meta.url));
  const html = await Deno.readTextFile(new URL("../../recipient/reveal.html", import.meta.url));
  const insideArtwork = await Deno.readTextFile(new URL("../../assets/images/cards/rewario-signature-card-inside.svg", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../js/gift-reveal.js", import.meta.url));
  assertIncludes(media, "isPortraitAssetEligible", "portrait approval and sanitisation check");
  assertIncludes(media, "isPortraitContextEligible", "revealed gift state gate");
  assertIncludes(media, "createSignedUrl", "short-lived private portrait URL");
  assertIncludes(media, "recipient_portrait_access_events", "append-only portrait access audit");
  assertIncludes(reveal, "card_dedication:", "dedication returned only after reveal PIN validation");
  assertIncludes(insideArtwork, 'viewBox="0 0 1200 840"', "landscape interior artwork artboard");
  assertIncludes(html, 'width="1200" height="840"', "landscape card image dimensions");
  assertIncludes(html, 'id="revealed-card-front-artwork"', "closed card front artwork");
  assertIncludes(html, 'id="revealed-card-inside-artwork"', "opened landscape inside artwork");
  assertIncludes(html, 'id="revealed-card-back-artwork"', "machine-readable card back");
  assertIncludes(html, 'id="revealed-card-view-back"', "recipient card back control");
  assertIncludes(html, 'id="revealed-recipient-portrait"', "recipient portrait image slot");
  assertIncludes(html, 'id="revealed-dedication"', "recipient dedication slot");
  assertIncludes(html, 'class="portrait-gift-card__recipient-panel"', "left recipient panel");
  assertIncludes(html, 'class="portrait-gift-card__sender-panel"', "right sender panel");
  assertIncludes(js, 'portraitElement.src = portraitUrl', "approved portrait presentation");
  assertIncludes(js, 'dedicationElement.textContent', "safe text-only dedication rendering");
  assertIncludes(js, "gift.digital_card", "ready-made catalogue design returned to recipient renderer");
  assertIncludes(js, "renderCode128BBarcode(gift.gift_reference", "unique digital gift reference is encoded on the card back");
  assertIncludes(js, 'portraitCard.dataset.cardState = "open"', "front-to-inside opening transition");
  assertIncludes(reveal, "createPublicDigitalCardSnapshot", "server-sanitised ready-made card design");
});
