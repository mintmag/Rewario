import { getSupabaseClient } from "./supabase.js";
import { composeGiftCardSvg } from "./card-studio/svg-composer.js";
import { renderCode128BBarcode } from "./code128.js";
import { clearOrderIdempotencyKey, createOrderFingerprint, formatMinor, getOrCreateOrderIdempotencyKey, parseMajorToMinor } from "./gift-redemption-contract.js";

const revealForm = document.querySelector("#gift-reveal-form");
const revealFormPanel = document.querySelector("#gift-reveal-form-panel");
const giftPanel = document.querySelector("#gift-revealed-panel");
const revealStatus = document.querySelector("#gift-reveal-status");
const redemptionPanel = document.querySelector("#gift-redemption-panel");
const productCollectionPanel = document.querySelector("#gift-product-collection-panel");
const productCollectionStatus = document.querySelector("#product-collection-status");
const productCollectionCodePanel = document.querySelector("#product-collection-code-panel");
const refreshProductCollectionCodeButton = document.querySelector("#refresh-product-collection-code");
const refreshProductCollectionStatusButton = document.querySelector("#refresh-product-collection-status");
const redemptionForm = document.querySelector("#gift-redemption-form");
const redemptionStatus = document.querySelector("#gift-redemption-status");
const retryOptionsButton = document.querySelector("#retry-redemption-options");
const orderPanel = document.querySelector("#gift-redemption-order-panel");
const orderForm = document.querySelector("#gift-redemption-order-form");
const orderStatus = document.querySelector("#gift-redemption-order-status");
const optionSelect = document.querySelector("#redemption_option");
const optionDescription = document.querySelector("#redemption-option-description");
const amountInput = document.querySelector("#redemption_amount");
const detailFields = document.querySelector("#redemption-detail-fields");
const merchantCreditFields = document.querySelector("#merchant-credit-redemption-fields");
const merchantCreditCitySelect = document.querySelector("#merchant-credit-redemption-city");
const merchantCreditProductSelect = document.querySelector("#merchant-credit-redemption-product");
const merchantCreditProductSummary = document.querySelector("#merchant-credit-redemption-product-summary");
const redemptionAmountLabel = document.querySelector("#redemption-amount-label");
const redemptionHistoryPanel = document.querySelector("#gift-redemption-history");
const redemptionHistoryStatus = document.querySelector("#redemption-history-status");
const redemptionHistoryList = document.querySelector("#redemption-history-list");
const refreshRedemptionHistoryButton = document.querySelector("#refresh-redemption-history");
const giftMediaPanel = document.querySelector("#revealed-media-messages");
const giftMediaStatus = document.querySelector("#revealed-media-status");
const giftMediaList = document.querySelector("#revealed-media-list");
const refreshGiftMediaButton = document.querySelector("#refresh-gift-media");

let currentGiftReference = null;
let currentCurrencyCode = "NGN";
let currentCurrencyExponent = 2;
let currentRemainingValueMinor = "0";
let redemptionAccessToken = null;
let revealAccessToken = null;
let activeRedemptionOptions = [];
let merchantCreditCities = [];
let merchantCreditProducts = [];

let activeCardFrontArtworkUrl = null;
let activeCardInsideArtworkUrl = null;
let brandLogoDataUriPromise = null;
async function getBrandLogoDataUri() {
  if (!brandLogoDataUriPromise) {
    brandLogoDataUriPromise = fetch("/assets/images/brand/logo.svg", { credentials: "same-origin", cache: "force-cache" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Brand artwork unavailable.");
        const bytes = new TextEncoder().encode(await response.text());
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        }
        return "data:image/svg+xml;base64," + btoa(binary);
      })
      .catch(() => new URL("/assets/images/brand/logo.svg", window.location.origin).href);
  }
  return brandLogoDataUriPromise;
}


/* Browser-level copy/print deterrence. This cannot prevent OS screenshots or external cameras. */
const protectedGiftCard = document.querySelector("#portrait-gift-card");
if (protectedGiftCard) {
  for (const eventName of ["contextmenu", "dragstart", "copy", "cut"]) {
    protectedGiftCard.addEventListener(eventName, (event) => event.preventDefault());
  }
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
      event.preventDefault();
    }
  });
  document.addEventListener("visibilitychange", () => {
    protectedGiftCard.dataset.protectionObscured = document.visibilityState === "hidden" ? "true" : "false";
  });
  globalThis.addEventListener("blur", () => { protectedGiftCard.dataset.protectionObscured = "true"; });
  globalThis.addEventListener("focus", () => { protectedGiftCard.dataset.protectionObscured = "false"; });
}


function getTabStorage() {
  try { return globalThis.sessionStorage; } catch { return null; }
}

function announce(element, message, kind = "info") {
  if (!element) return;
  element.textContent = message;
  element.dataset.kind = kind;
  element.hidden = !message;
}

async function invokeFunction(name, body) {
  const { data, error } = await getSupabaseClient().functions.invoke(name, { body });
  if (error) {
    let message = error.message || "The request could not be completed.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Keep the SDK error message. */ }
    }
    throw new Error(message);
  }
  if (!data?.success) throw new Error(data?.message || "The request could not be completed.");
  return data.data;
}


function renderGiftMedia(items) {
  giftMediaList?.replaceChildren();
  if (!giftMediaList) return;
  for (const item of items) {
    if (!item || !["audio", "video"].includes(item.media_type) ||
        typeof item.signed_url !== "string" || typeof item.mime_type !== "string") continue;
    const card = document.createElement("article");
    card.className = "revealed-media-item";
    const heading = document.createElement("h3");
    heading.textContent = item.media_type === "audio" ? "Voice message" : "Video message";
    const player = document.createElement(item.media_type === "audio" ? "audio" : "video");
    player.controls = true;
    player.preload = "metadata";
    player.src = item.signed_url;
    if (item.media_type === "video") player.playsInline = true;
    player.addEventListener("error", () => {
      announce(giftMediaStatus, "This message could not be played. Refresh the messages and try again.", "error");
    });
    card.append(heading, player);
    giftMediaList.append(card);
  }
}

async function loadGiftMediaMessages() {
  if (!revealAccessToken || !currentGiftReference || !giftMediaPanel) return;
  giftMediaPanel.hidden = false;
  giftMediaList?.replaceChildren();
  announce(giftMediaStatus, "Loading your voice and video messages…");
  if (refreshGiftMediaButton) refreshGiftMediaButton.disabled = true;
  try {
    const result = await invokeFunction("recipient-gift-media", {
      gift_reference: currentGiftReference,
      access_token: revealAccessToken,
    });
    const portraitElement = document.querySelector("#revealed-recipient-portrait");
    const portraitUrl = result.portrait?.signed_url;
    if (portraitElement) {
      if (typeof portraitUrl === "string" && portraitUrl.startsWith("https://")) {
        portraitElement.onerror = () => {
          portraitElement.onerror = null;
          portraitElement.removeAttribute("src");
          portraitElement.hidden = true;
        };
        portraitElement.src = portraitUrl;
        portraitElement.hidden = false;
      } else {
        portraitElement.removeAttribute("src");
        portraitElement.hidden = true;
      }
    }
    const items = Array.isArray(result.media) ? result.media : [];
    renderGiftMedia(items);
    if (items.length === 0) {
      giftMediaPanel.hidden = true;
      return;
    }
    announce(giftMediaStatus, "Your messages are ready. Press play to listen or watch.");
  } catch (error) {
    announce(giftMediaStatus,
      error instanceof Error ? error.message : "Your voice and video messages could not be loaded. Please refresh.",
      "error");
  } finally {
    if (refreshGiftMediaButton) refreshGiftMediaButton.disabled = false;
  }
}

refreshGiftMediaButton?.addEventListener("click", () => void loadGiftMediaMessages());

function applyEnvelopeDesign(envelope) {
  const scene = document.querySelector(".animated-envelope");
  if (!scene || !envelope || !Array.isArray(envelope.assets)) return { enabled: true, durationMs: 2600 };
  const assets = new Map(envelope.assets.filter(item => item && typeof item.role === "string" && typeof item.url === "string").map(item => [item.role, item]));
  const background = (selector, role) => {
    const asset = assets.get(role);
    const target = scene.querySelector(selector);
    if (!asset || !target) return;
    target.style.backgroundImage = 'url("' + asset.url + '")';
    target.style.backgroundSize = "cover";
    target.style.backgroundPosition = "center";
  };
  background(".animated-envelope__back", "envelope_exterior");
  background(".animated-envelope__flap", "envelope_flap");
  background(".animated-envelope__pocket", "envelope_interior");
  background(".animated-envelope", "envelope_texture");
  const seal = assets.get("envelope_seal");
  const sealImage = scene.querySelector(".animated-envelope__seal img");
  if (seal && sealImage) sealImage.src = seal.url;
  const decoration = assets.get("envelope_decoration");
  const decorationImage = scene.querySelector(".animated-envelope__decoration");
  if (decoration && decorationImage) {
    decorationImage.src = decoration.url;
    decorationImage.hidden = false;
  }
  const renderer = envelope.renderer && typeof envelope.renderer === "object" ? envelope.renderer : {};
  const aspect = renderer.aspectRatio === "portrait" ? "1 / 1.35" : renderer.aspectRatio === "square" ? "1 / 1" : "1.62 / 1";
  scene.style.aspectRatio = aspect;
  const animation = renderer.animation && typeof renderer.animation === "object" ? renderer.animation : {};
  const durationMs = Number.isInteger(animation.durationMs) ? Math.max(0, Math.min(2500, animation.durationMs)) : 1500;
  const enabled = animation.enabled !== false && durationMs > 0;
  scene.style.setProperty("--envelope-duration", durationMs + "ms");
  scene.style.setProperty("--envelope-easing", ["ease", "ease-in-out", "linear"].includes(animation.easing) ? animation.easing : "ease-in-out");
  return { enabled, durationMs: Math.max(500, durationMs) };
}

async function issueProductCollectionCode() {
  if (!revealAccessToken || !currentGiftReference || !productCollectionCodePanel) return;
  if (refreshProductCollectionCodeButton) refreshProductCollectionCodeButton.disabled = true;
  productCollectionCodePanel.hidden = true;
  announce(productCollectionStatus, "Preparing a secure one-time collection code…");
  try {
    const result = await invokeFunction("issue-gift-collection-pass", {
      gift_reference: currentGiftReference,
      access_token: revealAccessToken,
    });
    document.querySelector("#product-collection-code").textContent = result.collection_code;
    const expiry = result.expires_at ? new Date(result.expires_at) : null;
    document.querySelector("#product-collection-code-expiry").textContent =
      expiry && Number.isFinite(expiry.getTime()) ? "Expires " + expiry.toLocaleTimeString("en-NG") : "This code expires in 10 minutes.";
    productCollectionCodePanel.hidden = false;
    announce(productCollectionStatus, "Your product is ready. Show the one-time code to staff at the partner store.", "success");
  } catch (error) {
    announce(productCollectionStatus, error instanceof Error ? error.message : "A collection code could not be issued.", "error");
  } finally {
    if (refreshProductCollectionCodeButton) refreshProductCollectionCodeButton.disabled = false;
  }
}

refreshProductCollectionCodeButton?.addEventListener("click", () => void issueProductCollectionCode());

async function refreshProductCollectionStatus() {
  if (!revealAccessToken || !currentGiftReference || !refreshProductCollectionStatusButton) return;
  refreshProductCollectionStatusButton.disabled = true;
  announce(productCollectionStatus, "Refreshing your partner collection status…");
  try {
    const result = await invokeFunction("recipient-gift-product-collection-status", {
      gift_reference: currentGiftReference,
      access_token: revealAccessToken,
    });
    renderProductCollection(result);
  } catch (error) {
    announce(productCollectionStatus, error instanceof Error ? error.message : "Your collection status could not be refreshed.", "error");
  } finally {
    refreshProductCollectionStatusButton.disabled = false;
  }
}

refreshProductCollectionStatusButton?.addEventListener("click", () => void refreshProductCollectionStatus());

function renderProductCollection(collection) {
  if (!productCollectionPanel) return;
  productCollectionPanel.hidden = false;
  productCollectionCodePanel.hidden = true;
  document.querySelector("#product-collection-product").textContent =
    (collection?.product_name || "Your selected product") + " · Quantity " + String(collection?.quantity ?? 1);
  document.querySelector("#product-collection-store").textContent =
    [collection?.store_name, collection?.store_address, collection?.city_name].filter(Boolean).join(", ") || "Partner store details are being confirmed.";
  document.querySelector("#product-collection-price").textContent =
    collection?.total_price_minor ? "Paid total: " + formatMinor(collection.total_price_minor, collection.currency_code || currentCurrencyCode, currentCurrencyExponent) : "";
  const state = String(collection?.status || "unknown");
  if (state === "ready_for_collection") {
    void issueProductCollectionCode();
  } else if (state === "awaiting_merchant_confirmation") {
    announce(productCollectionStatus, "Your selected product is awaiting confirmation from the partner store. Collection instructions will appear here once confirmed.");
  } else if (state === "confirmed") {
    announce(productCollectionStatus, "The partner store has confirmed your product and is preparing it for collection.");
  } else if (state === "merchant_attention_required") {
    announce(productCollectionStatus, "The partner listing needs a further check. Please wait for Rewario to confirm the collection arrangements.", "warning");
  } else if (state === "refund_pending") {
    announce(productCollectionStatus, "The partner could not confirm this product. Your payment is in the refund-review queue; this is not yet a completed refund.", "warning");
  } else if (state === "collected") {
    announce(productCollectionStatus, "Your product has been collected successfully. This gift is complete.", "success");
  } else {
    announce(productCollectionStatus, "Your merchant collection status is being checked.");
  }
}

function renderGift(payload) {
  const gift = payload?.gift;
  if (payload?.session_scope !== "reveal" || typeof payload?.access_token !== "string" ||
      !gift || typeof gift.sender_message !== "string" ||
      typeof gift.gift_reference !== "string" ||
      typeof gift.remaining_value_minor !== "string") {
    throw new Error("The revealed gift details could not be displayed.");
  }
  const sender = gift.sender_display_mode === "anonymous"
    ? "Someone thoughtful"
    : gift.sender_display_mode === "company"
      ? (gift.company_name || "A company")
      : (gift.sender_display_name || "Your sender");

  revealAccessToken = payload.access_token;
  document.querySelector("#revealed-sender").textContent = sender;
  document.querySelector("#revealed-message").textContent = gift.sender_message;
  document.querySelector("#revealed-reference").textContent = gift.gift_reference;
  document.querySelector("#revealed-value").textContent = formatMinor(
    gift.original_value_minor, gift.currency_code, gift.currency_exponent,
  );
  document.querySelector("#revealed-remaining").textContent = formatMinor(
    gift.remaining_value_minor, gift.currency_code, gift.currency_exponent,
  );
  const recipient = document.querySelector("#revealed-recipient");
  const dedicationElement = document.querySelector("#revealed-dedication");
  const giftDetails = document.querySelector("#revealed-gift-details");
  recipient.textContent = gift.recipient_name || "Someone special";
  if (dedicationElement) dedicationElement.textContent = typeof gift.card_dedication === "string" ? gift.card_dedication : "";
  if (giftDetails) giftDetails.hidden = false;

  const frontArtwork = document.querySelector("#revealed-card-front-artwork");
  const insideArtwork = document.querySelector("#revealed-card-inside-artwork");
  const backBarcode = document.querySelector("#revealed-card-back-barcode");
  const surfaceControls = document.querySelector("#revealed-card-surface-controls");
  const viewBackButton = document.querySelector("#revealed-card-view-back");
  const viewInsideButton = document.querySelector("#revealed-card-view-inside");
  const thankYouInvite = document.querySelector("#recipient-thank-you-invite");
  const thankYouLink = document.querySelector("#recipient-thank-you-link");
  const frontTitle = document.querySelector("#revealed-card-front-title");
  const frontRecipient = document.querySelector("#revealed-card-front-recipient");
  const catalogueCard = gift.digital_card && typeof gift.digital_card === "object" ? gift.digital_card : null;
  const customCard = gift.card_design && typeof gift.card_design === "object" ? gift.card_design : null;
  const catalogueLayout = catalogueCard?.layout && typeof catalogueCard.layout === "object" ? catalogueCard.layout : {};
  const catalogueTheme = catalogueCard?.theme && typeof catalogueCard.theme === "object" ? catalogueCard.theme : {};
  const catalogueDecoration = catalogueCard?.decoration && typeof catalogueCard.decoration === "object" ? catalogueCard.decoration : {};
  const selectedDesign = customCard || (catalogueCard ? {
    theme: catalogueLayout.theme || "elegant",
    palette: catalogueTheme.palette || "champagne",
    elements: Array.isArray(catalogueDecoration.elements) ? catalogueDecoration.elements : [],
    heartPlacement: catalogueLayout.heart_placement || "balanced",
    flowerPlacement: catalogueLayout.flower_placement || "balanced",
    heartCount: Number(catalogueLayout.heart_count || 0),
    roseCount: Number(catalogueLayout.rose_count || 0),
    roseScale: Number(catalogueLayout.rose_scale || 1),
  } : null);
  const occasionHeading = typeof catalogueCard?.occasion_title === "string"
    ? catalogueCard.occasion_title : "A Thoughtful Gift";
  if (frontTitle) frontTitle.textContent = occasionHeading;
  if (frontRecipient) frontRecipient.textContent = gift.recipient_name ? "For " + gift.recipient_name : "";
  if (thankYouLink && typeof gift.gift_reference === "string") {
    thankYouLink.href = "/recipient/thank-you.html?code=" + encodeURIComponent(gift.gift_reference);
  }
  const cardLogoUrl = await getBrandLogoDataUri();
  if (frontArtwork && insideArtwork && selectedDesign && typeof composeGiftCardSvg === "function") {
    try {
      const common = { ...selectedDesign, theme: " ", recipient: "", sender: "", message: "", brandLogoHref: cardLogoUrl };
      const frontSvg = composeGiftCardSvg({ ...common, artworkOnly: false });
      const insideSvg = composeGiftCardSvg({ ...common, artworkOnly: true });
      if (activeCardFrontArtworkUrl) URL.revokeObjectURL(activeCardFrontArtworkUrl);
      if (activeCardInsideArtworkUrl) URL.revokeObjectURL(activeCardInsideArtworkUrl);
      activeCardFrontArtworkUrl = URL.createObjectURL(new Blob([frontSvg], { type: "image/svg+xml" }));
      activeCardInsideArtworkUrl = URL.createObjectURL(new Blob([insideSvg], { type: "image/svg+xml" }));
      frontArtwork.src = activeCardFrontArtworkUrl;
      frontArtwork.alt = occasionHeading + " Rewario card front cover";
      insideArtwork.src = activeCardInsideArtworkUrl;
      insideArtwork.alt = "Rewario two-panel inside spread";
    } catch {
      frontArtwork.src = "/assets/images/cards/rewario-signature-card.svg";
      insideArtwork.src = "/assets/images/cards/rewario-signature-card-inside.svg";
      frontArtwork.alt = "Rewario signature card front cover";
      insideArtwork.alt = "Rewario two-panel inside spread";
    }
  } else {
    if (frontArtwork) {
      frontArtwork.src = "/assets/images/cards/rewario-signature-card.svg";
      frontArtwork.alt = "Rewario signature card front cover";
    }
    if (insideArtwork) {
      insideArtwork.src = "/assets/images/cards/rewario-signature-card-inside.svg";
      insideArtwork.alt = "Rewario two-panel inside spread";
    }
  }

  if (backBarcode && typeof gift.gift_reference === "string") {
    try {
      const barcode = renderCode128BBarcode(gift.gift_reference, { x: 90, y: 590, maxWidth: 420, height: 92, moduleWidth: 1 });
      backBarcode.innerHTML = `<text x="300" y="560" text-anchor="middle" fill="#927448" font-family="Arial,sans-serif" font-size="15" font-weight="600" letter-spacing="1.2">A PRIVATE THANK-YOU AWAITS</text>${barcode}<text x="300" y="720" text-anchor="middle" fill="#765b43" font-family="Georgia,serif" font-size="12">Scan or enter this code in Rewario to send a private thank-you.</text>`;
    } catch {
      backBarcode.hidden = true;
      if (surfaceControls) surfaceControls.hidden = true;
    }
  }
  if (surfaceControls && viewBackButton && viewInsideButton) {
    surfaceControls.hidden = true;
    viewBackButton.hidden = false;
    viewInsideButton.hidden = true;
    viewBackButton.onclick = () => {
      if (portraitCard) portraitCard.dataset.cardState = "back";
      viewBackButton.hidden = true;
      viewInsideButton.hidden = false;
    };
    viewInsideButton.onclick = () => {
      if (portraitCard) portraitCard.dataset.cardState = "open";
      viewBackButton.hidden = false;
      viewInsideButton.hidden = true;
    };
  }

  const state = document.querySelector("#revealed-state");
  const envelopeAnimation = applyEnvelopeDesign(gift.envelope);
  const isMerchantProduct = gift.composition_route === "merchant_product";
  state.textContent = isMerchantProduct
    ? "Your selected product is being handled by the approved partner store."
    : gift.status === "redeemed"
      ? "This gift has already been fully redeemed."
      : gift.status === "partially_redeemed"
        ? "Part of this gift has been used. The remaining value is shown above."
        : "Your gift has been revealed. The redemption secret is separate from this reveal PIN.";

  currentGiftReference = gift.gift_reference;
  currentCurrencyCode = gift.currency_code;
  currentCurrencyExponent = gift.currency_exponent;
  currentRemainingValueMinor = gift.remaining_value_minor;
  revealFormPanel.hidden = true;
  giftPanel.hidden = false;
  const envelopeStage = document.querySelector("#envelope-opening-stage");
  const portraitScene = document.querySelector(".portrait-card-scene");
  const portraitCard = document.querySelector("#portrait-gift-card");
  const showGreetingCard = () => {
    if (portraitCard) portraitCard.dataset.cardState = "closed";
    // Move the same card node from the envelope into its full-size reading scene.
    // This makes the card itself emerge; the small slip is not a separate fake card.
    if (portraitCard && portraitScene && portraitCard.parentElement !== portraitScene) {
      portraitCard.classList.remove("is-emerging");
      portraitScene.append(portraitCard);
    }
    if (envelopeStage) envelopeStage.hidden = true;
    if (portraitScene) portraitScene.setAttribute("aria-hidden", "false");
    if (portraitCard) {
      portraitCard.classList.remove("is-visible");
      const reduceMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
      const openInsideSpread = () => {
        portraitCard.dataset.cardState = "open";
        if (surfaceControls) surfaceControls.hidden = false;
        if (thankYouInvite && typeof gift.gift_reference === "string") thankYouInvite.hidden = false;
      };
      if (reduceMotion) {
        portraitCard.classList.add("is-visible");
        openInsideSpread();
      } else if (typeof globalThis.requestAnimationFrame === "function") {
        globalThis.requestAnimationFrame(() => {
          portraitCard.classList.add("is-visible");
          globalThis.setTimeout(openInsideSpread, 650);
        });
      } else {
        portraitCard.classList.add("is-visible");
        globalThis.setTimeout(openInsideSpread, 650);
      }
    }
  };
  if (envelopeStage && portraitScene && envelopeAnimation.enabled && !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
    if (portraitCard) {
      portraitCard.classList.remove("is-visible");
      portraitCard.classList.add("is-emerging");
    }
    envelopeStage.hidden = false;
    envelopeStage.classList.remove("is-opening");
    // Reflow restarts the CSS sequence when a recipient retries a valid reveal.
    void envelopeStage.offsetWidth;
    envelopeStage.classList.add("is-opening");
    envelopeStage.addEventListener("animationend", (event) => {
      if (event.target === envelopeStage && event.animationName === "rewario-envelope-exit") {
        showGreetingCard();
      }
    }, { once: true });
    globalThis.setTimeout(() => {
      if (!envelopeStage.hidden) showGreetingCard();
    }, Math.round(envelopeAnimation.durationMs * 1.6) + 350);
  } else {
    if (envelopeStage) envelopeStage.hidden = true;
    showGreetingCard();
  }

  const canRedeem = (gift.status === "opened" || gift.status === "partially_redeemed") &&
    BigInt(gift.remaining_value_minor) > 0n;
  if (isMerchantProduct) {
    const values = document.querySelector(".revealed-values");
    if (values) values.hidden = true;
    redemptionPanel.hidden = true;
    renderProductCollection(gift.product_collection);
  } else {
    productCollectionPanel.hidden = true;
    redemptionPanel.hidden = false;
    void restoreRedemptionSession(canRedeem);
  }
  void loadGiftMediaMessages();
}

function createField(labelText, id, inputType = "text") {
  const wrapper = document.createElement("div");
  wrapper.className = "redemption-detail-field";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = labelText;
  const input = document.createElement(inputType === "select" ? "select" : "input");
  input.id = id;
  input.name = id;
  if (inputType !== "select") {
    input.type = inputType;
    input.autocomplete = "off";
  }
  wrapper.append(label, input);
  return { wrapper, input };
}

async function loadMerchantCreditCities() {
  if (!redemptionAccessToken || !currentGiftReference || !merchantCreditCitySelect) return;
  merchantCreditCitySelect.disabled = true;
  merchantCreditCitySelect.replaceChildren(new Option("Loading available cities…", ""));
  merchantCreditProductSelect?.replaceChildren(new Option("Choose a collection city first", ""));
  if (merchantCreditProductSelect) merchantCreditProductSelect.disabled = true;
  if (merchantCreditProductSummary) merchantCreditProductSummary.textContent = "";
  try {
    const result = await invokeFunction("list-merchant-credits-redemption-cities", {
      gift_reference: currentGiftReference,
      access_token: redemptionAccessToken,
    });
    merchantCreditCities = Array.isArray(result.cities) ? result.cities : [];
    merchantCreditCitySelect.replaceChildren(new Option(
      merchantCreditCities.length ? "Choose your collection city" : "No merchant collection cities available",
      "",
    ));
    for (const city of merchantCreditCities) {
      const option = document.createElement("option");
      option.value = city.id;
      option.textContent = city.name + (city.state_name ? ", " + city.state_name : "");
      merchantCreditCitySelect.append(option);
    }
    merchantCreditCitySelect.disabled = merchantCreditCities.length === 0;
    if (!merchantCreditCities.length && merchantCreditProductSummary) {
      merchantCreditProductSummary.textContent = "There are no approved merchant products available for collection at this time. Your gift value remains safe.";
    }
  } catch (error) {
    merchantCreditCitySelect.replaceChildren(new Option("Cities could not be loaded", ""));
    if (merchantCreditProductSummary) merchantCreditProductSummary.textContent =
      error instanceof Error ? error.message : "Available collection cities could not be loaded.";
  }
}

async function loadMerchantCreditProducts(cityId) {
  if (!redemptionAccessToken || !currentGiftReference || !cityId || !merchantCreditProductSelect) return;
  merchantCreditProductSelect.disabled = true;
  merchantCreditProductSelect.replaceChildren(new Option("Loading current products…", ""));
  if (merchantCreditProductSummary) merchantCreditProductSummary.textContent = "";
  try {
    const result = await invokeFunction("list-merchant-credits-redemption-products", {
      gift_reference: currentGiftReference,
      access_token: redemptionAccessToken,
      city_id: cityId,
    });
    merchantCreditProducts = Array.isArray(result.products) ? result.products : [];
    merchantCreditProductSelect.replaceChildren(new Option(
      merchantCreditProducts.length ? "Choose a product and store" : "No eligible products in this city",
      "",
    ));
    for (const product of merchantCreditProducts) {
      const option = document.createElement("option");
      option.value = product.listing_id;
      option.textContent = product.product_name + " · " + product.store_name + " · " +
        formatMinor(product.price_minor, product.currency_code || currentCurrencyCode, currentCurrencyExponent);
      merchantCreditProductSelect.append(option);
    }
    merchantCreditProductSelect.disabled = merchantCreditProducts.length === 0;
    if (!merchantCreditProducts.length && merchantCreditProductSummary) {
      merchantCreditProductSummary.textContent = "No currently approved, available product listings were found in this city. Choose another city; no gift value has been reserved.";
    }
  } catch (error) {
    merchantCreditProductSelect.replaceChildren(new Option("Products could not be loaded", ""));
    if (merchantCreditProductSummary) merchantCreditProductSummary.textContent =
      error instanceof Error ? error.message : "Current merchant products could not be loaded.";
  }
}

function configureMerchantCreditFields(option) {
  const enabled = option?.option_code === "merchant_voucher_ng";
  if (merchantCreditFields) merchantCreditFields.hidden = !enabled;
  if (redemptionAmountLabel) redemptionAmountLabel.hidden = enabled;
  if (amountInput) {
    amountInput.hidden = enabled;
    amountInput.disabled = enabled;
    amountInput.required = !enabled;
  }
  if (enabled) void loadMerchantCreditCities();
  else {
    merchantCreditProducts = [];
    if (merchantCreditCitySelect) merchantCreditCitySelect.value = "";
    if (merchantCreditProductSelect) {
      merchantCreditProductSelect.replaceChildren(new Option("Choose a collection city first", ""));
      merchantCreditProductSelect.disabled = true;
    }
    if (merchantCreditProductSummary) merchantCreditProductSummary.textContent = "";
  }
}

merchantCreditCitySelect?.addEventListener("change", () => {
  void loadMerchantCreditProducts(merchantCreditCitySelect.value);
});
merchantCreditProductSelect?.addEventListener("change", () => {
  const selected = merchantCreditProducts.find(item => item.listing_id === merchantCreditProductSelect.value);
  if (!merchantCreditProductSummary) return;
  merchantCreditProductSummary.textContent = selected
    ? [selected.merchant_name, selected.store_name, selected.store_address,
       "Price: " + formatMinor(selected.price_minor, selected.currency_code || currentCurrencyCode, currentCurrencyExponent)]
        .filter(Boolean).join(" · ")
    : "";
});

function renderOptionFields(option) {
  detailFields.replaceChildren();
  const schema = option.details_schema && typeof option.details_schema === "object" ? option.details_schema : {};

  if (option.requires_phone) {
    const field = createField("Recipient phone number", "phone_number", "tel");
    field.input.placeholder = "+2348012345678";
    field.input.inputMode = "tel";
    field.input.required = true;
    detailFields.append(field.wrapper);
  }
  if (option.requires_network) {
    const field = createField("Mobile network", "network", "select");
    field.input.required = true;
    const networks = Array.isArray(schema.network_values) ? schema.network_values : ["mtn", "glo", "airtel", "9mobile"];
    for (const network of networks) {
      if (!["mtn", "glo", "airtel", "9mobile"].includes(network)) continue;
      const choice = document.createElement("option");
      choice.value = network;
      choice.textContent = network.toUpperCase();
      field.input.append(choice);
    }
    detailFields.append(field.wrapper);
  }
  if (option.requires_offer && option.option_code !== "merchant_voucher_ng") {
    const field = createField("Offer reference", "offer_reference");
    field.input.placeholder = "Enter the offer reference";
    field.input.maxLength = 100;
    field.input.required = true;
    detailFields.append(field.wrapper);
  }
}

function renderOptions(options) {
  activeRedemptionOptions = Array.isArray(options) ? options : [];
  optionSelect.replaceChildren();

  for (const option of activeRedemptionOptions) {
    const choice = document.createElement("option");
    choice.value = option.option_code;
    choice.textContent = option.display_name;
    optionSelect.append(choice);
  }

  if (activeRedemptionOptions.length === 0) {
    orderPanel.hidden = true;
    announceRedemption(
      "Your redemption secret is verified, but no redemption options are currently enabled for this gift. Your gift value is safe; no amount has been reserved.",
      "info",
    );
    retryOptionsButton.hidden = false;
    retryOptionsButton.textContent = "Refresh redemption options";
    return;
  }

  redemptionForm.hidden = true;
  retryOptionsButton.hidden = true;
  orderPanel.hidden = false;
  const selected = activeRedemptionOptions[0];
  optionDescription.textContent = selected.description || "Choose an eligible redemption option.";
  amountInput.placeholder = "Amount in " + currentCurrencyCode;
  renderOptionFields(selected);
  configureMerchantCreditFields(selected);
}

function renderRedemptionHistory(orders) {
  if (!redemptionHistoryList || !redemptionHistoryPanel) return;
  redemptionHistoryList.replaceChildren();
  redemptionHistoryPanel.hidden = false;
  if (!Array.isArray(orders) || orders.length === 0) {
    const empty = document.createElement("p");
    empty.className = "reveal-note";
    empty.textContent = "No redemption requests have been made with this gift yet.";
    redemptionHistoryList.append(empty);
    return;
  }

  for (const order of orders) {
    const item = document.createElement("article");
    item.className = "redemption-history-item";
    const heading = document.createElement("div");
    heading.className = "redemption-history-item-heading";
    const name = document.createElement("strong");
    name.textContent = typeof order.option_name === "string" ? order.option_name : "Gift redemption";
    const status = document.createElement("span");
    status.className = "redemption-order-status";
    status.dataset.status = String(order.status || "unknown");
    status.textContent = String(order.status || "Status unavailable").replaceAll("_", " ");
    heading.append(name, status);

    const amount = document.createElement("p");
    amount.className = "redemption-history-amount";
    amount.textContent = formatMinor(order.amount_minor, order.currency_code || currentCurrencyCode, currentCurrencyExponent);
    const requested = document.createElement("p");
    requested.className = "reveal-note";
    const requestedDate = order.requested_at ? new Date(order.requested_at) : null;
    requested.textContent = requestedDate && Number.isFinite(requestedDate.getTime())
      ? "Requested " + requestedDate.toLocaleString("en-NG")
      : "Request date unavailable";
    item.append(heading, amount, requested);

    if (order.merchant_status) {
      const merchantInfo = document.createElement("p");
      merchantInfo.className = "reveal-note";
      merchantInfo.textContent = [
        order.product_name,
        order.store_name,
        order.store_address,
        "Merchant status: " + String(order.merchant_status).replaceAll("_", " "),
      ].filter(Boolean).join(" · ");
      item.append(merchantInfo);
      if (order.merchant_status === "awaiting_merchant_confirmation") {
        const note = document.createElement("p");
        note.className = "reveal-note";
        note.textContent = "The partner store is checking this product request. Your gift value is reserved but has not been spent.";
        item.append(note);
      } else if (order.merchant_status === "confirmed") {
        const note = document.createElement("p");
        note.className = "reveal-note";
        note.textContent = "The partner store confirmed availability and is preparing your item.";
        item.append(note);
      } else if (order.merchant_status === "declined" || order.merchant_status === "cancelled") {
        const note = document.createElement("p");
        note.className = "reveal-note";
        note.textContent = "The store could not fulfil this request. The reserved gift value has been released back to your available balance.";
        item.append(note);
      } else if (order.merchant_status === "ready_for_collection" && order.merchant_order_id) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button button-primary button-full";
        button.textContent = "Get one-time collection code";
        button.addEventListener("click", async () => {
          button.disabled = true;
          button.textContent = "Preparing secure code…";
          try {
            const pass = await invokeFunction("issue-merchant-gift-credit-collection-pass", {
              gift_reference: currentGiftReference,
              order_id: order.merchant_order_id,
              access_token: redemptionAccessToken,
            });
            const code = document.createElement("strong");
            code.className = "product-collection-code";
            code.textContent = pass.collection_code;
            const expiry = document.createElement("p");
            expiry.className = "reveal-note";
            const expiresAt = new Date(pass.expires_at);
            expiry.textContent = "Show this code at " + (order.store_name || "the partner store") +
              ". It expires " + (Number.isFinite(expiresAt.getTime()) ? expiresAt.toLocaleTimeString("en-NG") : "in 10 minutes") +
              " and can only be used once.";
            button.replaceWith(code, expiry);
          } catch (error) {
            button.disabled = false;
            button.textContent = "Try collection code again";
            announce(redemptionHistoryStatus, error instanceof Error ? error.message : "A collection code could not be issued.", "error");
          }
        });
        item.append(button);
      } else if (order.merchant_status === "collected") {
        const note = document.createElement("p");
        note.className = "reveal-note";
        note.textContent = "Collection confirmed. The reserved Rewario Credits have now been deducted from your gift.";
        item.append(note);
      }
    }

    const completedAt = order.fulfilled_at || order.failed_at || order.cancelled_at;
    if (completedAt) {
      const updated = document.createElement("p");
      updated.className = "reveal-note";
      const date = new Date(completedAt);
      updated.textContent = (order.status === "fulfilled" ? "Fulfilled " : "Updated ") +
        (Number.isFinite(date.getTime()) ? date.toLocaleString("en-NG") : "recently");
      item.append(updated);
    }
    redemptionHistoryList.append(item);
  }
}

async function loadRedemptionOrderHistory() {
  if (!redemptionAccessToken || !currentGiftReference || !redemptionHistoryPanel) return;
  redemptionHistoryPanel.hidden = false;
  announce(redemptionHistoryStatus, "Loading your redemption requests…");
  if (refreshRedemptionHistoryButton) refreshRedemptionHistoryButton.disabled = true;
  try {
    const result = await invokeFunction("list-gift-redemption-orders", {
      gift_reference: currentGiftReference,
      access_token: redemptionAccessToken,
    });
    currentRemainingValueMinor = String(result.remaining_value_minor ?? currentRemainingValueMinor);
    const remaining = document.querySelector("#revealed-remaining");
    if (remaining) remaining.textContent = formatMinor(currentRemainingValueMinor, result.currency_code || currentCurrencyCode, Number(result.currency_exponent ?? currentCurrencyExponent));
    renderRedemptionHistory(result.orders);
    announce(redemptionHistoryStatus, result.orders?.length ? "Redemption status is up to date." : "No redemption requests yet.");
  } catch (error) {
    announce(redemptionHistoryStatus, error instanceof Error ? error.message : "Redemption history could not be loaded.", "error");
  } finally {
    if (refreshRedemptionHistoryButton) refreshRedemptionHistoryButton.disabled = false;
  }
}

async function loadRedemptionOptions() {
  if (!redemptionAccessToken || !currentGiftReference) return;
  retryOptionsButton.hidden = true;
  announceRedemption("Loading enabled redemption options…");
  try {
    const result = await invokeFunction("list-gift-redemption-options", {
      gift_reference: currentGiftReference,
      access_token: redemptionAccessToken,
    });
    currentRemainingValueMinor = String(result.remaining_value_minor);
    currentCurrencyCode = result.currency_code || currentCurrencyCode;
    currentCurrencyExponent = Number(result.currency_exponent ?? currentCurrencyExponent);
    renderOptions(result.options);
    await loadRedemptionOrderHistory();
  } catch (error) {
    announceRedemption(error instanceof Error ? error.message : "Redemption options could not be loaded.", "error");
    retryOptionsButton.hidden = false;
    if (/session|unavailable/i.test(error instanceof Error ? error.message : "")) {
      redemptionForm.hidden = false;
      orderPanel.hidden = true;
      retryOptionsButton.hidden = true;
      redemptionAccessToken = null;
    }
  }
}

async function restoreRedemptionSession(canRedeem = true) {
  // Bearer tokens remain memory-only. Reloading requires the recipient to
  // enter the separate redemption secret again.
  redemptionAccessToken = null;
  orderPanel.hidden = true;
  retryOptionsButton.hidden = true;
  redemptionForm.hidden = false;
  if (!canRedeem) {
    announce(redemptionStatus, "This gift has no value available for new requests. Enter the separate redemption secret to review previous requests.");
  }
}

function announceOrder(message, kind = "info") {
  announce(orderStatus, message, kind);
}

revealForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = revealForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announce(revealStatus, "Verifying your gift securely…");
  try {
    const formData = new FormData(revealForm);
    const giftReference = String(formData.get("gift_reference") || "").trim().toUpperCase();
    const revealPin = String(formData.get("reveal_pin") || "").trim();
    if (!/^RW[A-Z0-9]{8,98}$/.test(giftReference)) throw new Error("Enter the gift reference printed on your Rewario gift.");
    if (!/^\d{8}$/.test(revealPin)) throw new Error("Your reveal PIN must contain exactly eight digits.");

    const result = await invokeFunction("reveal-gift", {
      gift_reference: giftReference,
      reveal_pin: revealPin,
    });
    renderGift(result);
    revealForm.reset();
  } catch (error) {
    announce(revealStatus, error instanceof Error ? error.message : "The gift could not be revealed.", "error");
    button.disabled = false;
  }
});

redemptionForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = redemptionForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announce(redemptionStatus, "Verifying your separate redemption secret…");
  try {
    const secret = String(new FormData(redemptionForm).get("redemption_secret") || "").trim().toUpperCase();
    if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$/.test(secret)) {
      throw new Error("Enter the 20-character redemption secret provided separately by the sender.");
    }
    const result = await invokeFunction("authorize-gift-redemption", {
      gift_reference: currentGiftReference,
      redemption_secret: secret,
    });
    if (!result.access_token || result.session_scope !== "redemption") {
      throw new Error("The redemption authorization could not be verified.");
    }
    redemptionAccessToken = result.access_token;
    redemptionForm.reset();
    redemptionForm.hidden = true;
    button.disabled = false;
    if (BigInt(currentRemainingValueMinor) > 0n) {
      await loadRedemptionOptions();
    } else {
      await loadRedemptionOrderHistory();
      announce(redemptionStatus, "Your gift has no remaining value for new requests. Previous redemption requests are shown below.");
    }
  } catch (error) {
    announce(redemptionStatus, error instanceof Error ? error.message : "The redemption secret could not be verified.", "error");
    button.disabled = false;
  }
});

retryOptionsButton?.addEventListener("click", () => void loadRedemptionOptions());
refreshRedemptionHistoryButton?.addEventListener("click", () => void loadRedemptionOrderHistory());

optionSelect?.addEventListener("change", () => {
  const selected = activeRedemptionOptions.find((option) => option.option_code === optionSelect.value);
  if (!selected) return;
  optionDescription.textContent = selected.description || "Choose an eligible redemption option.";
  renderOptionFields(selected);
  configureMerchantCreditFields(selected);
});

orderForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = orderForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announceOrder("Reserving the selected gift value…");
  try {
    const option = activeRedemptionOptions.find((item) => item.option_code === optionSelect.value);
    if (!option) throw new Error("Choose an available redemption option.");
    if (option.option_code === "merchant_voucher_ng") {
      const cityId = merchantCreditCitySelect?.value || "";
      const product = merchantCreditProducts.find(item => item.listing_id === merchantCreditProductSelect?.value);
      if (!cityId || !product) throw new Error("Choose an available merchant product and its collection city.");
      const amountMinor = String(product.price_minor);
      if (BigInt(amountMinor) > BigInt(currentRemainingValueMinor)) {
        throw new Error("This product costs more than the available gift value. Choose another eligible product; no top-up will be charged.");
      }
      const details = { city_id: cityId, listing_id: product.listing_id };
      const fingerprint = await createOrderFingerprint({
        giftReference: currentGiftReference,
        optionCode: option.option_code,
        amountMinor,
        details,
      });
      const tabStorage = getTabStorage();
      const idempotencyKey = getOrCreateOrderIdempotencyKey(tabStorage, currentGiftReference, fingerprint);
      const result = await invokeFunction("create-merchant-gift-credit-redemption", {
        gift_reference: currentGiftReference,
        access_token: redemptionAccessToken,
        listing_id: product.listing_id,
        city_id: cityId,
        amount_minor: Number(amountMinor),
        idempotency_key: idempotencyKey,
      });
      currentRemainingValueMinor = String(result.available_value_minor ?? currentRemainingValueMinor);
      const remaining = document.querySelector("#revealed-remaining");
      if (remaining) remaining.textContent = formatMinor(currentRemainingValueMinor, currentCurrencyCode, currentCurrencyExponent);
      announceOrder(
        "Your request for " + product.product_name + " at " + product.store_name +
        " has been sent to the merchant. " + formatMinor(amountMinor, product.currency_code || currentCurrencyCode, currentCurrencyExponent) +
        " is reserved, not spent. Your Rewario Credits will be deducted only after you collect the product and the merchant verifies your one-time code.",
        "success",
      );
      clearOrderIdempotencyKey(tabStorage, currentGiftReference);
      await loadRedemptionOrderHistory();
      return;
    }
    const amountMinor = parseMajorToMinor(amountInput.value, currentCurrencyExponent);
    const minimum = BigInt(String(option.minimum_amount_minor));
    const maximum = option.maximum_amount_minor == null ? null : BigInt(String(option.maximum_amount_minor));
    if (BigInt(amountMinor) < minimum) throw new Error("The amount is below the minimum for this option.");
    if (maximum !== null && BigInt(amountMinor) > maximum) throw new Error("The amount exceeds the maximum for this option.");
    if (BigInt(amountMinor) > BigInt(currentRemainingValueMinor)) throw new Error("The amount exceeds the available gift value.");

    const details = {};
    for (const name of ["phone_number", "network", "offer_reference"]) {
      const field = orderForm.elements.namedItem(name);
      if (field && String(field.value || "").trim()) details[name] = String(field.value).trim();
    }
    const fingerprint = await createOrderFingerprint({
      giftReference: currentGiftReference,
      optionCode: option.option_code,
      amountMinor,
      details,
    });
    const tabStorage = getTabStorage();
    const idempotencyKey = getOrCreateOrderIdempotencyKey(
      tabStorage,
      currentGiftReference,
      fingerprint,
    );
    const result = await invokeFunction("create-gift-redemption-order", {
      gift_reference: currentGiftReference,
      access_token: redemptionAccessToken,
      option_code: option.option_code,
      amount_minor: amountMinor,
      idempotency_key: idempotencyKey,
      details,
    });
    currentRemainingValueMinor = String(result.available_value_minor);
    document.querySelector("#revealed-remaining").textContent = formatMinor(
      currentRemainingValueMinor, currentCurrencyCode, currentCurrencyExponent,
    );
    const amountText = formatMinor(result.amount_minor, result.currency_code || currentCurrencyCode, currentCurrencyExponent);
    announceOrder(
      "Redemption request " + result.order_id + " is " + result.status +
      ". " + amountText + " is reserved. Available value: " +
      formatMinor(currentRemainingValueMinor, currentCurrencyCode, currentCurrencyExponent) +
      ". The ledger debit happens only after fulfilment is confirmed.",
      "success",
    );
    clearOrderIdempotencyKey(tabStorage, currentGiftReference);
    await loadRedemptionOrderHistory();
    amountInput.value = "";
    renderOptionFields(option);
    if (BigInt(currentRemainingValueMinor) <= 0n) {
      orderForm.querySelector('button[type="submit"]').disabled = true;
      announceOrder("No unreserved gift value remains. Your existing redemption request is awaiting fulfilment.", "success");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "The redemption request could not be reserved.";
    if (/redemption authorization has expired/i.test(message)) {
      redemptionAccessToken = null;
      redemptionForm.hidden = false;
      orderPanel.hidden = true;
      retryOptionsButton.hidden = true;
      announceRedemption("Your redemption session expired. Enter the separate redemption secret again.", "error");
    }
    if (/request identifier was already used/i.test(message)) {
      // The server rejected this key as bound to a different payload. Clear the
      // stale client retry record so the next attempt receives a fresh key.
      clearOrderIdempotencyKey(getTabStorage(), currentGiftReference);
    }
    announceOrder(message, "error");
  } finally {
    if (BigInt(currentRemainingValueMinor) > 0n) button.disabled = false;
  }
});
