const source = await Deno.readTextFile(new URL("./gift-reveal.js", import.meta.url));

function assertIncludes(value, label) {
  if (!source.includes(value)) throw new Error("Missing security invariant: " + label);
}
function assertExcludes(value, label) {
  if (source.includes(value)) throw new Error("Unsafe browser persistence found: " + label);
}

Deno.test("recipient reveal and redemption bearer tokens are not persisted in browser storage", () => {
  assertExcludes("sessionStorage.setItem", "sessionStorage token writes");
  assertExcludes("sessionStorage.getItem", "sessionStorage token reads");
  assertExcludes("sessionStorage.removeItem", "sessionStorage token lifecycle");
  assertExcludes("localStorage", "persistent local storage");
  assertExcludes("recipient-redemption-session", "stored redemption session key");
  assertExcludes("recipient-reveal-session", "stored reveal session key");
  assertIncludes("redemptionAccessToken = result.access_token", "redemption token held in page memory");
});

Deno.test("recipient must re-authorize after a page reload", () => {
  assertIncludes("redemptionAccessToken = null", "clear in-memory token on initial restore");
  assertIncludes("redemptionForm.hidden = false", "show separate-secret form after reload");
  assertIncludes("enter the separate redemption secret again", "explain re-authorization requirement");
});

Deno.test("fully redeemed gifts still permit a fresh secret check for redemption history", () => {
  assertIncludes("if (BigInt(currentRemainingValueMinor) > 0n)", "branch for available value");
  assertIncludes("await loadRedemptionOrderHistory()", "history path when no value remains");
});

Deno.test("recipient voice and video playback uses the short-lived reveal session in page memory", () => {
  assertIncludes("revealAccessToken = payload.access_token", "reveal session held in page memory");
  assertIncludes('invokeFunction("recipient-gift-media"', "recipient media endpoint call");
  assertIncludes("player.controls = true", "inline media playback controls");
  assertIncludes("player.preload = \"metadata\"", "no automatic media download before playback");
  assertExcludes("autoplay", "automatic playback");
});


Deno.test("recipient reveal animates the envelope before the greeting card", async () => {
  const page = await Deno.readTextFile(new URL("../recipient/reveal.html", import.meta.url));
  const styles = await Deno.readTextFile(new URL("../css/gift-reveal.css", import.meta.url));
  const envelopeIndex = page.indexOf('id="envelope-opening-stage"');
  const cardIndex = page.indexOf('id="portrait-gift-card"');
  const sceneIndex = page.indexOf('class="portrait-card-scene"');
  const frontIndex = page.indexOf('id="revealed-card-front-artwork"');
  const insideIndex = page.indexOf('id="revealed-card-inside-artwork"');
  if (envelopeIndex < 0 || cardIndex < envelopeIndex || sceneIndex < cardIndex ||
      frontIndex < cardIndex || insideIndex < frontIndex) {
    throw new Error("The closed front cover must slide out before opening to the landscape inside spread.");
  }
  assertIncludes('portraitCard.dataset.cardState = "closed"', "card begins with its front cover closed");
  assertIncludes('portraitCard.dataset.cardState = "open"', "card opens to the inside spread after emerging");
  assertIncludes("gift.digital_card", "ready-made catalogue design is rendered for the recipient");
  for (const selector of [
    ".animated-envelope__flap", ".animated-envelope__seal",
    ".animated-envelope__pocket", "@keyframes rewario-envelope-flap", "@keyframes rewario-card-emerge",
  ]) {
    if (!styles.includes(selector)) throw new Error("Missing envelope animation component: " + selector);
  }
  if (!styles.includes("@media(prefers-reduced-motion:reduce)")) {
    throw new Error("Reduced-motion users need a direct reveal path.");
  }
  if (!source.includes("portraitScene.append(portraitCard)") || !source.includes("rewario-envelope-exit")) {
    throw new Error("The same greeting card must physically emerge before its full-size presentation.");
  }
});

Deno.test("the animated envelope seal uses Rewario's official ribbon-R artwork", async () => {
  const page = await Deno.readTextFile(new URL("../recipient/reveal.html", import.meta.url));
  if (!page.includes('/assets/images/brand/envelope-seal.svg')) {
    throw new Error("The envelope animation must use the official Rewario seal artwork.");
  }
});
