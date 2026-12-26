import { getSupabaseClient } from "./supabase.js";
import { clearOrderIdempotencyKey, createOrderFingerprint, formatMinor, getOrCreateOrderIdempotencyKey, parseMajorToMinor } from "./gift-redemption-contract.js";

const revealForm = document.querySelector("#gift-reveal-form");
const revealFormPanel = document.querySelector("#gift-reveal-form-panel");
const giftPanel = document.querySelector("#gift-revealed-panel");
const revealStatus = document.querySelector("#gift-reveal-status");
const redemptionPanel = document.querySelector("#gift-redemption-panel");
const redemptionForm = document.querySelector("#gift-redemption-form");
const redemptionStatus = document.querySelector("#gift-redemption-status");
const retryOptionsButton = document.querySelector("#retry-redemption-options");
const orderPanel = document.querySelector("#gift-redemption-order-panel");
const orderForm = document.querySelector("#gift-redemption-order-form");
const orderStatus = document.querySelector("#gift-redemption-order-status");
const topUpQuotePanel = document.querySelector("#recipient-top-up-quote-panel");
const topUpQuoteDetails = document.querySelector("#recipient-top-up-quote-details");
const approveTopUpButton = document.querySelector("#approve-recipient-top-up");
const declineTopUpButton = document.querySelector("#decline-recipient-top-up");
const topUpQuoteStatus = document.querySelector("#recipient-top-up-quote-status");
const optionSelect = document.querySelector("#redemption_option");
const optionDescription = document.querySelector("#redemption-option-description");
const redemptionChoiceNotice = document.querySelector("#redemption-choice-notice");
const amountInput = document.querySelector("#redemption_amount");
const detailFields = document.querySelector("#redemption-detail-fields");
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
let activeTopUpQuoteId = null;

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
    let responseDetails;
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
        if (payload?.error?.details && typeof payload.error.details === "object") {
          responseDetails = payload.error.details;
        }
      } catch { /* Keep the SDK error message. */ }
    }
    const enriched = new Error(message);
    if (responseDetails) enriched.details = responseDetails;
    throw enriched;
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

function applyInnerCardDesign(cardDesign, card) {
  if (!card || !cardDesign || typeof cardDesign !== "object") return;
  const theme = cardDesign.theme && typeof cardDesign.theme === "object" ? cardDesign.theme : {};
  const safeColour = (value, fallback) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  card.style.setProperty("--rw-card-base", safeColour(theme.base, "#4B1025"));
  card.style.setProperty("--rw-card-accent", safeColour(theme.accent, "#D4AF68"));
  card.style.setProperty("--rw-card-canvas", safeColour(theme.canvas, "#F9EEDB"));
  card.dataset.designFamily = String(theme.family || "signature");
  card.dataset.designCode = String(cardDesign.code || "rewario-signature");
  card.dataset.designStyle = String(theme.background_style || "minimal");
  card.dataset.designOrnament = String(cardDesign.decoration?.ornament || "minimal");
  card.setAttribute("aria-label", "Rewario card design: " + String(cardDesign.name || "Rewario Signature"));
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
  recipient.textContent = gift.recipient_name ? "A gift for " + gift.recipient_name : "A gift prepared with care";
  const state = document.querySelector("#revealed-state");
  const envelopeAnimation = applyEnvelopeDesign(gift.envelope);
  state.textContent = gift.status === "redeemed"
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
  applyInnerCardDesign(gift.card_design, portraitCard);
  const showGreetingCard = () => {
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
      if (typeof globalThis.requestAnimationFrame === "function") {
        globalThis.requestAnimationFrame(() => portraitCard.classList.add("is-visible"));
      } else {
        portraitCard.classList.add("is-visible");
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
  redemptionPanel.hidden = false;
  void restoreRedemptionSession(canRedeem);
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

function renderOptionFields(option) {
  detailFields.replaceChildren();
  amountInput.readOnly = false;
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
  if (option.requires_offer) {
    const offers = Array.isArray(schema.offers) ? schema.offers : [];
    if (offers.length) {
      const field = createField(option.option_code === "merchant_voucher_ng" ? "Choose a merchant product and redemption location" : "Choose a partner experience", "offer_reference", "select");
      field.input.required = true;
      field.input.add(new Option("Choose an eligible option", ""));
      for (const offer of offers) {
        if (!offer || typeof offer.value !== "string" || typeof offer.label !== "string") continue;
        const optionNode = new Option(offer.label, offer.value);
        if (offer.amount_minor !== undefined && offer.amount_minor !== null) optionNode.dataset.amountMinor = String(offer.amount_minor);
        field.input.add(optionNode);
      }
      field.input.addEventListener("change", () => {
        const selected = offers.find(offer => offer && offer.value === field.input.value);
        if (selected && selected.amount_minor !== undefined && selected.amount_minor !== null) {
          amountInput.value = (Number(selected.amount_minor) / 100).toFixed(2);
          amountInput.readOnly = true;
        } else {
          amountInput.readOnly = false;
        }
      });
      detailFields.append(field.wrapper);
    } else {
      const field = createField("Offer reference", "offer_reference");
      field.input.placeholder = "Enter the offer reference";
      field.input.maxLength = 100;
      field.input.required = true;
      detailFields.append(field.wrapper);
    }
  }
  const dynamicFields = Array.isArray(schema.fields) ? schema.fields : [];
  for (const definition of dynamicFields) {
    if (!definition || typeof definition.name !== "string" ||
        !["service_type","provider_code","customer_reference","account_type"].includes(definition.name)) continue;
    const type = definition.type === "select" ? "select" : "text";
    const field = createField(typeof definition.label === "string" ? definition.label : "Redemption detail", definition.name, type);
    field.input.required = definition.required === true;
    if (type === "select") {
      field.input.add(new Option("Choose an option", ""));
      if (Array.isArray(definition.options)) {
        for (const item of definition.options) {
          if (item && typeof item.value === "string" && typeof item.label === "string") {
            field.input.add(new Option(item.label, item.value));
          }
        }
      }
    } else {
      field.input.maxLength = Number.isInteger(definition.max_length) ? Math.min(120, Math.max(1, definition.max_length)) : 80;
      field.input.autocomplete = "off";
    }
    detailFields.append(field.wrapper);
  }
}

function renderOptions(options, giftChoiceMode = "free_choice", selectedRedemption = null) {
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
  if (redemptionChoiceNotice) {
    if (giftChoiceMode === "restricted" && selectedRedemption) {
      const label = selectedRedemption.product_name || selectedRedemption.offer_name || selectedRedemption.display_name || "the selected value service";
      const partner = selectedRedemption.merchant_name || selectedRedemption.partner_name || "";
      const location = selectedRedemption.store_name || selectedRedemption.store_address || "";
      redemptionChoiceNotice.textContent = "This is a restricted gift for " + label + (partner ? " · " + partner : "") + (location ? " · " + location : "") + ". Redeem according to the sender's selection and its terms.";
    } else {
      redemptionChoiceNotice.textContent = "This gift gives you free choice. Select an eligible Rewario merchant, partner experience or enabled value service. You may split your remaining gift value across eligible redemptions.";
    }
  }
  amountInput.placeholder = "Amount in " + currentCurrencyCode;
  renderOptionFields(selected);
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
    renderOptions(result.options, result.gift_choice_mode, result.selected_redemption);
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
  hideTopUpQuote();
  orderPanel.hidden = true;
  retryOptionsButton.hidden = true;
  redemptionForm.hidden = false;
  if (!canRedeem) {
    announce(redemptionStatus, "This gift has no value available for new requests. Enter the separate redemption secret to review previous requests.");
  }
}


function hideTopUpQuote() {
  activeTopUpQuoteId = null;
  if (topUpQuotePanel) topUpQuotePanel.hidden = true;
  if (topUpQuoteDetails) topUpQuoteDetails.replaceChildren();
  if (approveTopUpButton) approveTopUpButton.hidden = false;
  if (declineTopUpButton) declineTopUpButton.hidden = false;
  announce(topUpQuoteStatus, "");
}

function addQuoteLine(parent, label, value, emphasize = false) {
  const line = document.createElement("p");
  line.className = emphasize ? "reveal-quote-line reveal-quote-line-total" : "reveal-quote-line";
  const caption = document.createElement("span");
  caption.textContent = label;
  const amount = document.createElement(emphasize ? "strong" : "span");
  amount.textContent = value;
  line.append(caption, amount);
  parent.append(line);
}

function renderTopUpQuote(preview) {
  const terms = preview?.terms;
  const item = terms?.item;
  if (!topUpQuotePanel || !topUpQuoteDetails || !terms || !item ||
      typeof terms.shortfall_minor !== "string" || typeof terms.item_price_minor !== "string" ||
      typeof terms.gift_contribution_minor !== "string") {
    throw new Error("The recipient approval terms could not be displayed safely.");
  }
  activeTopUpQuoteId = String(preview.quote_id);
  topUpQuoteDetails.replaceChildren();
  const heading = document.createElement("h4");
  heading.textContent = item.product_name || "Selected merchant product";
  topUpQuoteDetails.append(heading);
  const merchant = document.createElement("p");
  merchant.className = "reveal-note";
  merchant.textContent = [item.merchant_name, item.store_name].filter(Boolean).join(" · ");
  topUpQuoteDetails.append(merchant);
  addQuoteLine(topUpQuoteDetails, "Item price", formatMinor(terms.item_price_minor, terms.currency_code, currentCurrencyExponent));
  addQuoteLine(topUpQuoteDetails, "Gift value applied", formatMinor(terms.gift_contribution_minor, terms.currency_code, currentCurrencyExponent));
  addQuoteLine(topUpQuoteDetails, "Additional payment you would need to make", formatMinor(terms.shortfall_minor, terms.currency_code, currentCurrencyExponent), true);
  const consent = document.createElement("p");
  consent.className = "reveal-note";
  consent.textContent = String(terms.consent_text || "");
  topUpQuoteDetails.append(consent);
  const expiry = document.createElement("p");
  expiry.className = "reveal-note";
  const expiryDate = new Date(terms.expires_at);
  expiry.textContent = "Quote expires " + (Number.isFinite(expiryDate.getTime()) ? expiryDate.toLocaleString("en-NG") : "soon") + ".";
  topUpQuoteDetails.append(expiry);
  topUpQuotePanel.hidden = false;
  approveTopUpButton.hidden = false;
  declineTopUpButton.hidden = false;
  announce(topUpQuoteStatus, "Review every amount and item detail before choosing approve or decline.");
}

async function createRecipientTopUpQuote(listingId) {
  if (!redemptionAccessToken || !currentGiftReference) throw new Error("Verify your separate redemption secret again.");
  const auth = await getSupabaseClient().auth.getSession();
  if (auth.error || !auth.data?.session?.user?.id) {
    throw new Error("Sign in to your Rewario account to review and approve an additional payment. You will not be charged by signing in.");
  }
  if (!/^[0-9a-f-]{36}$/i.test(listingId)) throw new Error("Choose a valid merchant product listing.");
  hideTopUpQuote();
  announceOrder("Checking the live merchant price and preparing an exact shortfall quote…");
  const quote = await invokeFunction("create-recipient-redemption-top-up-quote", {
    gift_reference: currentGiftReference,
    access_token: redemptionAccessToken,
    listing_id: listingId,
    idempotency_key: "recipient-top-up:" + crypto.randomUUID(),
  });
  const preview = await invokeFunction("decide-recipient-redemption-top-up", {
    quote_id: quote.quote_id,
    access_token: redemptionAccessToken,
    decision: "preview",
  });
  renderTopUpQuote(preview);
  announceOrder("The exact shortfall is shown below. No redemption has been reserved and no payment has been taken.");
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

approveTopUpButton?.addEventListener("click", async () => {
  if (!activeTopUpQuoteId || !redemptionAccessToken) return;
  approveTopUpButton.disabled = true;
  declineTopUpButton.disabled = true;
  announce(topUpQuoteStatus, "Recording your approval for these exact terms…");
  try {
    const result = await invokeFunction("decide-recipient-redemption-top-up", {
      quote_id: activeTopUpQuoteId,
      access_token: redemptionAccessToken,
      decision: "approve",
    });
    approveTopUpButton.hidden = true;
    declineTopUpButton.hidden = true;
    announce(topUpQuoteStatus, result.message || "Approval recorded. No payment has been taken and checkout is not enabled.", "success");
  } catch (error) {
    announce(topUpQuoteStatus, error instanceof Error ? error.message : "Your approval could not be recorded. Review the quote again.", "error");
  } finally {
    approveTopUpButton.disabled = false;
    declineTopUpButton.disabled = false;
  }
});

declineTopUpButton?.addEventListener("click", async () => {
  if (!activeTopUpQuoteId || !redemptionAccessToken) return;
  approveTopUpButton.disabled = true;
  declineTopUpButton.disabled = true;
  try {
    const result = await invokeFunction("decide-recipient-redemption-top-up", {
      quote_id: activeTopUpQuoteId,
      access_token: redemptionAccessToken,
      decision: "decline",
    });
    announce(topUpQuoteStatus, result.message || "You declined the additional payment. No payment was taken.", "success");
    approveTopUpButton.hidden = true;
    declineTopUpButton.hidden = true;
  } catch (error) {
    announce(topUpQuoteStatus, error instanceof Error ? error.message : "Your decision could not be recorded.", "error");
  } finally {
    approveTopUpButton.disabled = false;
    declineTopUpButton.disabled = false;
  }
});

retryOptionsButton?.addEventListener("click", () => void loadRedemptionOptions());
refreshRedemptionHistoryButton?.addEventListener("click", () => void loadRedemptionOrderHistory());

optionSelect?.addEventListener("change", () => {
  const selected = activeRedemptionOptions.find((option) => option.option_code === optionSelect.value);
  if (!selected) return;
  optionDescription.textContent = selected.description || "Choose an eligible redemption option.";
  renderOptionFields(selected);
});

orderForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = orderForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announceOrder("Reserving the selected gift value…");
  try {
    const option = activeRedemptionOptions.find((item) => item.option_code === optionSelect.value);
    if (!option) throw new Error("Choose an available redemption option.");
    const amountMinor = parseMajorToMinor(amountInput.value, currentCurrencyExponent);
    const minimum = BigInt(String(option.minimum_amount_minor));
    const maximum = option.maximum_amount_minor == null ? null : BigInt(String(option.maximum_amount_minor));
    if (BigInt(amountMinor) < minimum) throw new Error("The amount is below the minimum for this option.");
    if (maximum !== null && BigInt(amountMinor) > maximum) throw new Error("The amount exceeds the maximum for this option.");
    if (BigInt(amountMinor) > BigInt(currentRemainingValueMinor)) {
      if (option.option_code !== "merchant_voucher_ng") throw new Error("This redemption option costs more than the available gift value. Additional-payment approval is currently supported only for eligible merchant products.");
      const listingField = orderForm.elements.namedItem("offer_reference");
      await createRecipientTopUpQuote(String(listingField?.value || "").trim());
      return;
    }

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
    const shortfall = error instanceof Error ? error.details : undefined;
    if (shortfall?.checkout_enabled === false &&
        typeof shortfall.item_price_minor === "string" &&
        typeof shortfall.gift_contribution_minor === "string" &&
        typeof shortfall.shortfall_minor === "string") {
      hideTopUpQuote();
      announceOrder(
        "Item price: " + formatMinor(shortfall.item_price_minor, currentCurrencyCode, currentCurrencyExponent) +
        ". Gift contribution: " + formatMinor(shortfall.gift_contribution_minor, currentCurrencyCode, currentCurrencyExponent) +
        ". Additional payment required: " + formatMinor(shortfall.shortfall_minor, currentCurrencyCode, currentCurrencyExponent) +
        ". This balance breakdown is informational and may change before you retry. No payment has been taken. Recipient approval and secure checkout are not enabled yet, so this item has not been reserved.",
        "error",
      );
      return;
    }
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
