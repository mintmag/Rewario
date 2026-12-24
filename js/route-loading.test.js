function assertIncludes(source, value, label) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}
function assertExcludes(source, value, label) {
  if (source.includes(value)) throw new Error(label + ": must not include " + value);
}
async function read(path) {
  return await Deno.readTextFile(new URL(path, import.meta.url));
}

Deno.test("public homepage stays static-first and does not load authenticated application modules", async () => {
  const html = await read("../index.html");
  assertIncludes(html, '<h1>A more beautiful way to make someone feel remembered.</h1>', "server-readable primary heading");
  assertIncludes(html, 'type="module" src="/js/pwa.js"', "optional PWA enhancement");
  assertExcludes(html, 'src="/js/app.js"', "customer dashboard bundle");
  assertExcludes(html, 'src="/js/supabase.js"', "Supabase client");
  assertExcludes(html, 'src="/js/auth.js"', "authentication client");
  assertExcludes(html, 'src="/js/admin-redemptions.js"', "admin operations bundle");
  assertExcludes(html, 'src="/js/gift-create.js"', "gift creation bundle");
  assertExcludes(html, 'src="/js/gift-reveal.js"', "recipient reveal bundle");
});

Deno.test("customer dashboard loads its own feature entry point only", async () => {
  const html = await read("../customer/dashboard.html");
  assertIncludes(html, 'src="/js/app.js"', "dashboard entry point");
  assertExcludes(html, 'src="/js/admin-redemptions.js"', "admin bundle");
  assertExcludes(html, 'src="/js/gift-create.js"', "gift creation bundle");
  assertExcludes(html, 'src="/js/gift-reveal.js"', "recipient reveal bundle");
});

Deno.test("gift creation, recipient reveal and admin each have isolated entry points", async () => {
  const [create, reveal, admin] = await Promise.all([
    read("../customer/gifts/create.html"),
    read("../recipient/reveal.html"),
    read("../admin/redemptions/index.html"),
  ]);
  assertIncludes(create, 'src="/js/gift-create.js"', "gift creation entry point");
  assertExcludes(create, 'src="/js/admin-redemptions.js"', "admin bundle on gift creation");
  assertExcludes(create, 'src="/js/gift-reveal.js"', "reveal bundle on gift creation");
  assertIncludes(reveal, 'src="/js/gift-reveal.js"', "recipient reveal entry point");
  assertExcludes(reveal, 'src="/js/app.js"', "dashboard bundle on recipient reveal");
  assertExcludes(reveal, 'src="/js/admin-redemptions.js"', "admin bundle on recipient reveal");
  assertIncludes(admin, 'src="/js/admin-redemptions.js"', "admin entry point");
  assertExcludes(admin, 'src="/js/app.js"', "dashboard bundle on admin");
  assertExcludes(admin, 'src="/js/gift-create.js"', "gift creation bundle on admin");
});

Deno.test("feature pages load route-specific styles rather than unrelated feature styles", async () => {
  const [dashboard, create, reveal, admin] = await Promise.all([
    read("../customer/dashboard.html"),
    read("../customer/gifts/create.html"),
    read("../recipient/reveal.html"),
    read("../admin/redemptions/index.html"),
  ]);
  assertIncludes(dashboard, 'href="/css/dashboard.css"', "dashboard styles");
  assertExcludes(dashboard, 'href="/css/gift-reveal.css"', "reveal styles on dashboard");
  assertIncludes(create, 'href="/css/gifts.css"', "gift creation styles");
  assertExcludes(create, 'href="/css/admin-redemptions.css"', "admin styles on gift creation");
  assertIncludes(reveal, 'href="/css/gift-reveal.css?v=', "recipient reveal styles");
  assertExcludes(reveal, 'href="/css/dashboard.css"', "dashboard styles on recipient reveal");
  assertIncludes(admin, 'href="/css/admin-redemptions.css"', "admin styles");
  assertExcludes(admin, 'href="/css/gift-reveal.css"', "reveal styles on admin");
});

Deno.test("recipient reveal opens the envelope and lifts one 5:7 portrait card only after successful verification", async () => {
  const [html, script, styles] = await Promise.all([
    read("../recipient/reveal.html"),
    read("../js/gift-reveal.js"),
    read("../css/gift-reveal.css"),
  ]);
  assertIncludes(html, 'id="portrait-gift-card"', "single portrait greeting card");
  assertIncludes(html, 'class="portrait-card-scene"', "full-size card destination");
  assertIncludes(html, 'id="revealed-message"', "sender message on the card");
  assertIncludes(html, 'id="revealed-remaining"', "remaining gift value on the card");
  assertIncludes(script, 'giftPanel.hidden = false;', "revealed content visibility after server verification");
  assertIncludes(script, 'portraitCard.classList.add("is-emerging")', "real card emerges from the envelope");
  assertIncludes(script, 'portraitScene.append(portraitCard)', "the same card node moves into the reading scene");
  assertIncludes(script, 'event.animationName === "rewario-envelope-exit"', "card follows the envelope-opening sequence");
  assertIncludes(styles, "@media(prefers-reduced-motion:reduce)", "reduced-motion fallback");
  assertIncludes(styles, "@keyframes rewario-card-emerge", "card emergence animation");
  assertIncludes(styles, "aspect-ratio:5/7", "approved portrait card proportions");
  assertExcludes(html, "bookfold-open-card", "no landscape book-fold card");
  assertExcludes(script, "bookfoldCard", "no legacy book-fold reveal logic");
});


Deno.test("service-media recipient route verifies access before rendering inline playback", async () => {
  const [html, script, styles, worker] = await Promise.all([
    read("../recipient/service-media.html"),
    read("../js/service-media.js"),
    read("../css/service-media.css"),
    read("../service-worker.js"),
  ]);
  assertIncludes(html, 'name="robots" content="noindex, nofollow"', "private recipient route indexing");
  assertIncludes(html, 'id="service-media-request-form"', "recipient reference request form");
  assertIncludes(html, 'id="service-media-verify-form"', "recipient OTP verification form");
  assertIncludes(html, 'id="service-media-player-list"', "inline media player container");
  assertIncludes(script, 'invoke("request-service-media-access"', "recipient code request");
  assertIncludes(script, 'invoke("verify-service-media-access"', "recipient code verification");
  assertIncludes(script, 'invoke("recipient-service-media"', "authorised media playback");
  assertIncludes(script, 'media.controls = true;', "native inline media controls");
  assertIncludes(script, 'window.addEventListener("pagehide"', "clear access token when leaving");
  assertExcludes(script, 'localStorage', "persistent browser storage for recipient access");
  assertExcludes(script, 'sessionStorage', "session browser storage for recipient access");
  assertIncludes(worker, 'url.pathname.startsWith("/recipient/")', "recipient pages remain network-only");
  assertIncludes(styles, ".service-media-player-list", "responsive inline media presentation");
});


Deno.test("physical Surprise supports direct recording and attaches media to its saved order", async () => {
  const [html, script, studio, mediaService] = await Promise.all([
    read("../customer/surprises/index.html"),
    read("../customer/surprises/surprises.js"),
    read("../js/media-studio.js"),
    read("../js/services/media.service.js"),
  ]);
  assertIncludes(html, 'id="gift-media-start"', "direct recording control");
  assertIncludes(html, 'id="gift-media-stop"', "recording stop control");
  assertIncludes(html, 'id="gift-media-file"', "choose existing recording");
  assertIncludes(html, 'id="gift-media-audio-preview"', "voice preview");
  assertIncludes(html, 'id="gift-media-video-preview"', "video preview");
  assertIncludes(html, 'id="gift-media-sharing-consent"', "recording consent");
  assertIncludes(script, 'uploadServiceMediaRecording(recording.blob, "physical_surprise"', "physical order media attachment");
  assertIncludes(script, "calculatePhysicalCardPricePreview", "trusted physical card price preview");
  assertIncludes(script, "View price preview", "customer price preview action");
  assertIncludes(script, 'order.order_id', "saved order context");
  assertIncludes(script, 'surprise-media-retry', "retry media attachment");
  assertIncludes(studio, 'navigator.mediaDevices.getUserMedia', "in-page camera and microphone recording");
  assertIncludes(studio, 'URL.createObjectURL', "local preview before attachment");
  assertIncludes(mediaService, 'uploadToSignedUrl', "direct private object-storage upload");
  assertExcludes(mediaService, 'download(', "no download-first recording workflow");
});


Deno.test("customer Surprise tracking page is private and uses its isolated authenticated entry point", async () => {
  const [html, script, styles] = await Promise.all([
    read("../customer/surprises/tracking.html"),
    read("../customer/surprises/tracking.js"),
    read("../css/delivery-tracking.css"),
  ]);
  assertIncludes(html, 'content="noindex,nofollow,noarchive"', "private customer tracking route");
  assertIncludes(html, 'src="/customer/surprises/tracking.js"', "isolated tracking entry point");
  assertIncludes(script, "listMySurpriseOrders", "authenticated customer order list");
  assertIncludes(script, "getSurpriseDeliveryTracking", "customer delivery timeline");
  assertIncludes(script, "watchForSignOut", "sign-out session guard");
  assertIncludes(styles, ".tracking-timeline", "delivery timeline presentation");
});


Deno.test("recipient gift reveal begins with the Rewario signature envelope artwork", async () => {
  const [html, svg, styles] = await Promise.all([
    read("../recipient/reveal.html"),
    read("../assets/images/brand/signature-envelope-closed.svg"),
    read("../css/gift-reveal.css"),
  ]);
  assertIncludes(html, 'src="/assets/images/brand/signature-envelope-closed.svg"', "signature envelope artwork");
  assertIncludes(svg, "exact official integrated ribbon-R logo symbol", "official Rewario logo on the signature seal");
  assertIncludes(svg, "translate(459.3 412.6) scale(.15)", "centred ribbon-R seal artwork");
  const [standaloneSeal, envelopeArtwork, closedEnvelope, officialLogo] = await Promise.all([
    read("../assets/images/brand/envelope-seal.svg"),
    read("../assets/images/brand/signature-envelope.svg"),
    read("../assets/images/brand/signature-envelope-closed.svg"),
    read("../assets/images/brand/logo.svg"),
  ]);
  const officialMark = officialLogo.match(/<g transform="translate\(2 5\) scale\(\.34\)"[\s\S]*?<\/g>/)?.[0];
  if (!officialMark) throw new Error("Official integrated ribbon-R group is missing from logo.svg.");
  const officialPaths = [...officialMark.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]);
  if (officialPaths.length !== 9) throw new Error("Expected all nine paths of the approved Rewario ribbon-R symbol.");
  for (const path of officialPaths) {
    assertIncludes(standaloneSeal, path, "standalone seal must reuse official logo geometry");
    assertIncludes(envelopeArtwork, path, "signature envelope must reuse official logo geometry");
  }
  assertIncludes(standaloneSeal, "translate(83.8 104.9) scale(.62)", "standalone seal uses the official ribbon-R");
  assertIncludes(standaloneSeal, '<linearGradient id="green"', "standalone seal defines the emerald ribbon gradient");
  assertIncludes(envelopeArtwork, "translate(388.4 336.2) scale(.23)", "envelope seal uses the official ribbon-R");
  assertIncludes(closedEnvelope, "translate(459.3 412.6) scale(.15)", "closed envelope centres the official ribbon-R");
  assertExcludes(standaloneSeal, "rotate(45)", "standalone seal has no flower rosette");
  assertExcludes(envelopeArtwork, "rotate(45)", "envelope seal has no flower rosette");
  assertIncludes(svg, "fill=\"url(#green)\"", "emerald detail retained in the seal mark");
  assertIncludes(svg, "REWARIO", "Rewario envelope wordmark");
  assertIncludes(styles, ".animated-envelope", "responsive opening-envelope styling");
});


Deno.test("corporate gifting workspace is private and creates only campaign drafts", async () => {
  const [html, script, service] = await Promise.all([
    read("../customer/corporate/index.html"),
    read("../customer/corporate/corporate.js"),
    read("../js/services/corporate.service.js"),
  ]);
  assertIncludes(html, 'content="noindex,nofollow,noarchive"', "private corporate workspace");
  assertIncludes(html, 'src="/customer/corporate/corporate.js"', "corporate page entry point");
  assertIncludes(script, "createCorporateCampaign", "campaign draft submission");
  assertIncludes(script, "not been approved, funded or sent", "draft-only customer explanation");
  assertIncludes(service, 'invokeAuthenticatedFunction("corporate-campaigns"', "secure campaign draft endpoint");
});


Deno.test("delivery operations route loads its isolated private administration entry point", async () => {
  const [html, script] = await Promise.all([
    Deno.readTextFile(new URL("../admin/delivery/index.html", import.meta.url)),
    Deno.readTextFile(new URL("../admin/delivery/delivery.js", import.meta.url)),
  ]);
  if (!html.includes('content="noindex,nofollow,noarchive"')) throw new Error("Delivery operations must remain private.");
  if (!html.includes('src="/admin/delivery/delivery.js"')) throw new Error("Delivery operations entry point is missing.");
  if (!script.includes("admin-delivery-operations")) throw new Error("Delivery operations server endpoint is missing.");
});

Deno.test("envelope and wax-seal marks use the exact official Rewario ribbon-R path geometry", async () => {
  const [logo, signatureEnvelope, standaloneSeal, closedEnvelope] = await Promise.all([
    read("../assets/images/brand/logo.svg"),
    read("../assets/images/brand/signature-envelope.svg"),
    read("../assets/images/brand/envelope-seal.svg"),
    read("../assets/images/brand/signature-envelope-closed.svg"),
  ]);
  const symbolPaths = (svg, label) => {
    const group = svg.match(/<g transform="translate\([^"]+\) scale\([^"]+\)" stroke-linejoin="round">([\s\S]*?)<\/g>/);
    if (!group) throw new Error(label + ": official ribbon-R group is missing.");
    return [...group[1].matchAll(/<path\b[^>]*\bd="([^"]+)"/g)].map((match) => match[1]);
  };
  const official = symbolPaths(logo, "official logo");
  if (official.length !== 9) throw new Error("Official ribbon-R path count changed unexpectedly.");
  for (const [svg, label] of [
    [signatureEnvelope, "signature envelope"],
    [standaloneSeal, "standalone wax seal"],
    [closedEnvelope, "closed recipient envelope"],
  ]) {
    const artwork = symbolPaths(svg, label);
    if (artwork.length !== official.length || artwork.some((path, index) => path !== official[index])) {
      throw new Error(label + " must reuse the exact official Rewario ribbon-R paths.");
    }
    assertIncludes(svg, 'url(#green)', label + " emerald ribbon accent");
  }
});
