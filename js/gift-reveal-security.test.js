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
  if (envelopeIndex < 0 || cardIndex < envelopeIndex || sceneIndex < cardIndex) {
    throw new Error("The real portrait card must begin inside the envelope before its full-size scene.");
  }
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


Deno.test("recipient sees exact item price, gift contribution and shortfall without a payment attempt", async () => {
  const endpoint = await Deno.readTextFile(new URL("../supabase/functions/create-gift-redemption-order/index.ts", import.meta.url));
  if (!endpoint.includes("REDEMPTION_SHORTFALL_REQUIRES_APPROVAL") ||
      !endpoint.includes("gift_contribution_minor") ||
      !endpoint.includes("shortfall_minor") ||
      !endpoint.includes("item_price_minor")) {
    throw new Error("The API must return the exact item/gift/shortfall breakdown.");
  }
  if (!endpoint.includes("checkout_enabled: false") ||
      !endpoint.includes("payment_taken: false") ||
      !endpoint.includes("No payment has been taken")) {
    throw new Error("The API must explicitly confirm that checkout is disabled and no payment was taken.");
  }
  assertIncludes("formatMinor(shortfall.item_price_minor", "recipient UI displays item price");
  assertIncludes("formatMinor(shortfall.gift_contribution_minor", "recipient UI displays gift contribution");
  assertIncludes("formatMinor(shortfall.shortfall_minor", "recipient UI displays exact additional payment");
  assertIncludes("Recipient approval and secure checkout are not enabled yet", "recipient UI does not imply approval or payment is available");
});
