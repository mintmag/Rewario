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


Deno.test("recipient reveal animates the envelope before the book-fold card", async () => {
  const page = await Deno.readTextFile(new URL("../recipient/reveal.html", import.meta.url));
  const styles = await Deno.readTextFile(new URL("../css/gift-reveal.css", import.meta.url));
  if (page.indexOf('id="envelope-opening-stage"') < 0 ||
      page.indexOf('id="envelope-opening-stage"') > page.indexOf('class="bookfold-scene"')) {
    throw new Error("The envelope opening scene must appear before the gift card.");
  }
  for (const selector of [
    ".animated-envelope__flap", ".animated-envelope__seal",
    ".animated-envelope__card-slip", "@keyframes rewar io-envelope-flap",
  ]) {
    if (!styles.includes(selector)) throw new Error("Missing envelope animation component: " + selector);
  }
  if (!styles.includes("@media(prefers-reduced-motion:reduce)")) {
    throw new Error("Reduced-motion users need a direct reveal path.");
  }
  if (!source.includes("showBookfoldCard") || !source.includes("rewario-envelope-exit")) {
    throw new Error("The book-fold card must follow the envelope animation.");
  }
});

Deno.test("the animated envelope seal uses Rewario's official ribbon-R artwork", async () => {
  const page = await Deno.readTextFile(new URL("../recipient/reveal.html", import.meta.url));
  if (!page.includes('/assets/images/brand/envelope-seal.svg')) {
    throw new Error("The envelope animation must use the official Rewario seal artwork.");
  }
});
