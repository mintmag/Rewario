import { assertStringIncludes, assertStringExcludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("customer physical card preview uses the single 5:7 portrait artwork family", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/surprises/index.html", import.meta.url));
  const css = await Deno.readTextFile(new URL("../../css/surprises.css", import.meta.url));
  const front = await Deno.readTextFile(new URL("../../assets/images/cards/rewario-signature-card.svg", import.meta.url));
  const inside = await Deno.readTextFile(new URL("../../assets/images/cards/rewario-signature-card-inside.svg", import.meta.url));
  const back = await Deno.readTextFile(new URL("../../assets/images/cards/rewario-signature-card-back.svg", import.meta.url));
  for (const svg of [front, inside, back]) assertStringIncludes(svg, 'viewBox="0 0 600 840"');
  assertStringIncludes(html, "rewario-signature-card.svg");
  assertStringIncludes(html, "rewario-signature-card-inside.svg");
  assertStringIncludes(html, "rewario-signature-card-back.svg");
  assertStringIncludes(css, "aspect-ratio:5/7");
  assertStringExcludes(html, "book-fold-gift-card.svg");
  assertStringExcludes(html, "book-style card");
});

Deno.test("recipient greeting uses one portrait card after the envelope reveal", async () => {
  const html = await Deno.readTextFile(new URL("../../recipient/reveal.html", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../js/gift-reveal.js", import.meta.url));
  const css = await Deno.readTextFile(new URL("../../css/gift-reveal.css", import.meta.url));
  assertStringIncludes(html, 'id="portrait-gift-card"');
  assertStringIncludes(html, "rewario-signature-card-inside.svg");
  assertStringIncludes(js, 'document.querySelector("#portrait-gift-card")');
  assertStringIncludes(js, 'portraitCard.classList.add("is-visible")');
  assertStringIncludes(css, "aspect-ratio:5/7");
  assertStringExcludes(html, "bookfold-open-card");
  assertStringExcludes(js, "bookfoldScene");
});


Deno.test("recipient sees the actual portrait card rise from inside the envelope before the reading scene", async () => {
  const html = await Deno.readTextFile(new URL("../../recipient/reveal.html", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../js/gift-reveal.js", import.meta.url));
  const css = await Deno.readTextFile(new URL("../../css/gift-reveal.css", import.meta.url));
  const envelopeStart = html.indexOf('<div class="animated-envelope">');
  const cardStart = html.indexOf('id="portrait-gift-card"');
  const pocketStart = html.indexOf('class="animated-envelope__pocket"');
  const sceneStart = html.indexOf('class="portrait-card-scene"');
  if (!(envelopeStart >= 0 && cardStart > envelopeStart && pocketStart > cardStart && sceneStart > pocketStart)) {
    throw new Error("The portrait card must be layered inside the envelope pocket before it is moved to the reading scene.");
  }
  assertStringIncludes(js, "portraitScene.append(portraitCard)");
  assertStringIncludes(js, 'portraitCard.classList.add("is-emerging")');
  assertStringIncludes(css, "@keyframes rewario-card-emerge");
  assertStringIncludes(css, "translateY(-68%)");
  assertStringIncludes(css, "calc(var(--envelope-duration,1500ms)*1.3)");
});

Deno.test("recipient reveal renders a saved Card Studio design without replacing the existing card content", async () => {
  const source = await Deno.readTextFile(new URL("../../js/gift-reveal.js", import.meta.url));
  const composer = await Deno.readTextFile(new URL("../../js/card-studio/svg-composer.js", import.meta.url));
  assertStringIncludes(source, "gift.card_design");
  assertStringIncludes(source, "composeGiftCardSvg");
  assertStringIncludes(source, "artworkOnly: true");
  assertStringIncludes(source, "URL.createObjectURL");
  assertStringIncludes(composer, "if(input.artworkOnly)");
});


Deno.test("gift reveal returns only the validated saved Card Studio design", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/reveal-gift/index.ts", import.meta.url));
  assertStringIncludes(source, "createPublicCardDesignSnapshot(gift.design_snapshot)");
  assertStringIncludes(source, "card_design: cardDesign");
  assertStringIncludes(source, "function createPublicCardDesignSnapshot(value: unknown)");
});


Deno.test("recipient reveal allowlist supports the expanded flower artwork", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/reveal-gift/index.ts", import.meta.url));
  assertStringIncludes(source, '"rose","tulip","sunflower","lily","heart"');
  assertStringIncludes(source, "design.elements.length > 10");
});
