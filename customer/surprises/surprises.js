import { getVerifiedUser } from "/js/auth.js";
import { listPhysicalCardCatalogue, createPhysicalCardOrderDraft, createPhysicalProductOrderDraft, newSurpriseOrderIdempotencyKey, calculatePhysicalCardPricePreview, quoteSurpriseDelivery } from "/js/services/surprise.service.js";
import { bindMessageStudio } from "/js/message-studio.js";
import { getGiftMediaRecording, clearGiftMediaRecording } from "/js/media-studio.js";
import { uploadServiceMediaRecording, uploadRecipientPortrait } from "/js/services/media.service.js";
import { bindRecipientPortrait } from "/js/recipient-portrait-ui.js";

const form = document.querySelector("#surprise-order-form");
const deliveryCheckButton = document.querySelector("#surprise-delivery-check");
const deliveryQuoteStatus = document.querySelector("#surprise-delivery-quote");
const deliveryStateInput = document.querySelector("#surprise-state");
const deliveryCityInput = document.querySelector("#surprise-city");
let currentDeliveryQuote = null;
let currentDeliveryQuoteKey = "";
function deliveryLocationKey() {
  return (deliveryStateInput?.value || "").trim().toLowerCase() + "|" + (deliveryCityInput?.value || "").trim().toLowerCase();
}
async function checkSurpriseDelivery() {
  const state = deliveryStateInput?.value.trim() || "";
  const city = deliveryCityInput?.value.trim() || "";
  if (!state || !city) throw new Error("Enter the recipient's state and city first.");
  if (deliveryCheckButton) deliveryCheckButton.disabled = true;
  if (deliveryQuoteStatus) deliveryQuoteStatus.textContent = "Checking approved Rewario delivery coverage and local schedule…";
  try {
    const quote = await quoteSurpriseDelivery(state, city);
    currentDeliveryQuote = quote;
    currentDeliveryQuoteKey = deliveryLocationKey();
    if (quote.estimate_status === "estimated" && quote.earliest_delivery_date && quote.latest_delivery_date) {
      const fmt = (value) => new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(value + "T12:00:00Z"));
      deliveryQuoteStatus.textContent = "Estimated delivery window: " + fmt(quote.earliest_delivery_date) + " – " + fmt(quote.latest_delivery_date) + " (" + quote.timezone + "). " + quote.message;
    } else {
      deliveryQuoteStatus.textContent = quote.message || "Coverage is available; Rewario will confirm the delivery window after operational review.";
    }
    return quote;
  } finally {
    if (deliveryCheckButton) deliveryCheckButton.disabled = false;
  }
}
deliveryCheckButton?.addEventListener("click", () => checkSurpriseDelivery().catch(error => {
  currentDeliveryQuote = null; currentDeliveryQuoteKey = "";
  if (deliveryQuoteStatus) deliveryQuoteStatus.textContent = error?.message || "Delivery availability could not be confirmed.";
}));
for (const input of [deliveryStateInput, deliveryCityInput]) input?.addEventListener("input", () => {
  currentDeliveryQuote = null; currentDeliveryQuoteKey = "";
  if (deliveryQuoteStatus) deliveryQuoteStatus.textContent = "Location changed. Check delivery availability again.";
});


/* Location-based supplier marketplace discovery; supplier identity stays private. */
const marketplaceRoot = document.querySelector("#surprise-marketplace-products");
const marketplaceStatus = document.querySelector("#surprise-marketplace-status");
const marketplaceSearch = document.querySelector("#surprise-catalogue-search");
const marketplaceState = document.querySelector("#surprise-catalogue-state");
const marketplaceCity = document.querySelector("#surprise-catalogue-city");
const selectedMarketplaceProducts = new Map();
async function loadMarketplaceProducts() {
  const state = marketplaceState?.value.trim() || "";
  const city = marketplaceCity?.value.trim() || "";
  if (!state || !city) {
    if (marketplaceStatus) marketplaceStatus.textContent = "Enter both the delivery state and city.";
    return;
  }
  if (marketplaceSearch) marketplaceSearch.disabled = true;
  if (marketplaceRoot) marketplaceRoot.textContent = "Checking approved products and delivery availability…";
  try {
    const { getRuntimeConfig } = await import("/js/config.js");
    const config = getRuntimeConfig();
    const url = new URL("/functions/v1/list-surprise-product-addons", config.supabaseUrl);
    url.searchParams.set("state", state);
    url.searchParams.set("city", city);
    const response = await fetch(url, {
      method: "GET",
      headers: { apikey: config.supabasePublishableKey, Accept: "application/json" },
      credentials: "omit", cache: "no-store"
    });
    const payload = await response.json();
    if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.products)) {
      throw new Error(payload?.message || "The product catalogue could not be checked.");
    }
    const products = payload.data.products;
    marketplaceRoot.replaceChildren();
    if (!products.length) {
      const empty = document.createElement("p");
      empty.className = "surprise-muted";
      empty.textContent = "There are currently no approved, in-stock supplier products with confirmed delivery to this city. You can still continue with a physical Rewario card-only order.";
      marketplaceRoot.append(empty);
    } else {
      for (const product of products) {
        const article = document.createElement("article");
        article.className = "surprise-marketplace-product";
        const title = document.createElement("h3"); title.textContent = product.name || "Gift item";
        const description = document.createElement("p"); description.textContent = product.description || product.category || "Approved physical gift item";
        const price = document.createElement("strong");
        price.textContent = new Intl.NumberFormat("en-NG", {style:"currency",currency:"NGN"}).format(Number(product.unit_price_minor)/100) + " each";
        const availability = document.createElement("small");
        availability.textContent = "Delivery: " + (product.delivery?.minimum_days ?? "—") + "–" + (product.delivery?.maximum_days ?? "—") + " days · Stock confirmed " + new Date(product.stock_confirmed_at).toLocaleDateString("en-NG");
        const chooseLabel = document.createElement("label");
        chooseLabel.className = "surprise-product-choice";
        const choose = document.createElement("input");
        choose.type = "checkbox";
        choose.checked = selectedMarketplaceProducts.has(product.id);
        choose.addEventListener("change", () => {
          if (choose.checked) selectedMarketplaceProducts.set(product.id, { product_id: product.id, quantity: 1 });
          else selectedMarketplaceProducts.delete(product.id);
          chooseLabel.classList.toggle("is-selected", choose.checked);
        });
        const chooseText = document.createElement("span");
        chooseText.textContent = "Include with my Rewario card";
        chooseLabel.append(choose, chooseText);
        article.append(title, description, price, availability, chooseLabel);
        marketplaceRoot.append(article);
      }
    }
    if (marketplaceStatus) marketplaceStatus.textContent = payload.message || "Marketplace availability checked. Final product orders require fresh server-side stock and quote validation.";
  } catch (error) {
    if (marketplaceRoot) marketplaceRoot.textContent = error?.message || "Marketplace products are temporarily unavailable.";
    if (marketplaceStatus) marketplaceStatus.textContent = "Please try again later. No product or price has been reserved.";
  } finally {
    if (marketplaceSearch) marketplaceSearch.disabled = false;
  }
}
marketplaceSearch?.addEventListener("click", () => void loadMarketplaceProducts());


const designsRoot = document.querySelector("#surprise-designs");
const printOptionsRoot = document.querySelector("#surprise-print-options");
const printSelectionStatus = document.querySelector("#surprise-print-selection-status");
const status = document.querySelector("#surprise-form-status");
const submit = document.querySelector("#surprise-submit");
const result = document.querySelector("#surprise-order-result");
const contactSelect = document.querySelector("#surprise-contact-preference");
const consentWrap = document.querySelector("#surprise-contact-consent-wrap");
const mediaUploadStatus = document.querySelector("#surprise-media-upload-status");
const mediaRetryButton = document.querySelector("#surprise-media-retry");
let catalogue = null;
let pendingMediaOrderId = null;
let orderDraftCreated = false;
const recipientPortrait = bindRecipientPortrait({
  input: document.querySelector("#surprise-recipient-portrait"),
  preview: document.querySelector("#surprise-recipient-portrait-preview"),
  status: document.querySelector("#surprise-recipient-portrait-status"),
  removeButton: document.querySelector("#surprise-recipient-portrait-remove"),
  consent: document.querySelector("#surprise-recipient-portrait-consent"),
  layout: document.querySelector("#surprise-portrait-layout"),
});


bindMessageStudio({
  messageInput: document.querySelector("#surprise-card-message"),
  occasion: document.querySelector("#surprise-message-occasion"),
  tone: document.querySelector("#surprise-message-tone"),
  relationship: document.querySelector("#surprise-message-relationship"),
  length: document.querySelector("#surprise-message-length"),
  notes: document.querySelector("#surprise-message-notes"),
  status: document.querySelector("#surprise-message-status"),
  generate: document.querySelector("#surprise-message-generate"),
  refine: document.querySelector("#surprise-message-refine")
});


const previewMockup = document.querySelector("#surprise-card-mockup");
const previewMessage = document.querySelector("#surprise-preview-message");
const previewSender = document.querySelector("#surprise-preview-sender");
const previewDesign = document.querySelector("#surprise-preview-design");
const previewMessageInput = document.querySelector("#surprise-card-message");
const previewSenderInput = document.querySelector("#surprise-sender-name");
function updateCardPreview() {
  if (previewMessage && previewMessageInput) previewMessage.textContent = previewMessageInput.value.trim() || "Your personal message will appear here.";
  if (previewSender && previewSenderInput) previewSender.textContent = previewSenderInput.value.trim() || "With love";
  const selected = form?.querySelector('input[name="cardDesignId"]:checked');
  const chosen = catalogue?.designs?.find(item => item.id === selected?.value);
  if (previewDesign) previewDesign.textContent = chosen?.name || "SIGNATURE COLLECTION";
}
document.querySelectorAll("[data-card-view]").forEach(button => {
  button.addEventListener("click", () => {
    const view = button.dataset.cardView;
    if (!["front", "inside", "back"].includes(view) || !previewMockup) return;
    previewMockup.dataset.view = view;
    document.querySelectorAll("[data-card-view]").forEach(control => control.setAttribute("aria-pressed", String(control === button)));
  });
});
previewMessageInput?.addEventListener("input", updateCardPreview);
previewSenderInput?.addEventListener("input", updateCardPreview);

function announce(message, error = false) {
  status.textContent = message;
  status.dataset.kind = error ? "error" : "info";
}

function renderPrintOptions(data) {
  if (!printOptionsRoot) return;
  printOptionsRoot.replaceChildren();
  const options = Array.isArray(data.print_options) ? data.print_options : [];
  if (!options.length) {
    const empty = document.createElement("p");
    empty.className = "surprise-muted";
    empty.textContent = "The print preference catalogue is being prepared. A physical card design can be saved only after a size, paper and finish preference has been configured.";
    printOptionsRoot.append(empty);
    if (printSelectionStatus) printSelectionStatus.textContent = "No print preferences are available yet.";
    if (submit) submit.disabled = true;
    return;
  }
  for (const option of options) {
    const label = document.createElement("label");
    label.className = "surprise-print-option";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "printOptionId";
    radio.value = option.id;
    radio.required = true;
    radio.addEventListener("change", () => {
      printOptionsRoot.querySelectorAll(".surprise-print-option").forEach(item => item.classList.toggle("is-selected", item === label));
      if (printSelectionStatus) printSelectionStatus.textContent = option.size?.production_ready
        ? "Selected: " + option.name + " · " + (option.size?.label || "Card size") + ". Final price will be confirmed in your quote."
        : "Preference saved: " + option.name + " · " + (option.size?.label || "Card size") + ". Printer proof, production approval and a confirmed quote are still required before payment or dispatch.";
      if (submit) submit.disabled = false;
    });
    const details = document.createElement("span");
    details.className = "surprise-print-option__details";
    const heading = document.createElement("strong");
    heading.textContent = option.name;
    const meta = document.createElement("small");
    meta.textContent = [option.size?.label, option.size?.paper_type, option.size?.paper_weight_gsm ? option.size.paper_weight_gsm + " gsm" : null, option.finish || option.size?.finish, option.print_method?.replaceAll("_", " ")].filter(Boolean).join(" · ");
    const description = document.createElement("span");
    description.textContent = option.description || (option.premium ? "Premium print finish." : "Rewario print finish.");
    const dimensions = document.createElement("small");
    dimensions.textContent = option.size?.width_mm + " × " + option.size?.height_mm + " mm · " + (option.size?.print_sides || "Print specification");
    const tag = document.createElement("em");
    tag.textContent = option.size?.production_ready
      ? (option.premium ? "Premium finish" : "Signature finish")
      : "Preference only · proof and quote required";
    details.append(heading, meta, description, dimensions, tag);
    label.append(radio, details);
    printOptionsRoot.append(label);
  }
  if (submit) submit.disabled = true;
  if (printSelectionStatus) printSelectionStatus.textContent = "Choose your preferred card size, paper texture and finish. Provisional options can be saved as an unpaid draft; production requires a verified printer proof and quote.";
}

function renderDesigns(data) {
  if (!data.designs.length) {
    designsRoot.textContent = "The Rewario card collection is being prepared. No physical order can be submitted until a published card design and verified print option are available.";
    submit.disabled = true;
    return;
  }
  designsRoot.replaceChildren();
  data.designs.forEach((design, index) => {
    const label = document.createElement("label");
    label.className = "surprise-design-option";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "cardDesignId";
    radio.value = design.id;
    radio.required = true;
    radio.checked = index === 0;
    radio.addEventListener("change", () => {
      updateCardPreview();
      designsRoot.querySelectorAll(".surprise-design-option").forEach(item => item.classList.toggle("is-selected", item === label));
    });
    const details = document.createElement("span");
    details.className = "surprise-design-option__details";
    const swatch = document.createElement("span");
    swatch.className = "surprise-design-swatch";
    const theme = design.theme || {};
    swatch.style.setProperty("--card-base", theme.base || "#4b1025");
    swatch.style.setProperty("--card-accent", theme.accent || "#d4af68");
    swatch.style.setProperty("--card-canvas", theme.canvas || "#f7f0e5");
    swatch.dataset.style = String(theme.background_style || "minimal");
    swatch.dataset.ornament = String(design.decoration?.ornament || "minimal");
    swatch.textContent = design.name;
    const title = document.createElement("strong");
    title.textContent = design.name;
    const description = document.createElement("small");
    description.textContent = design.description || design.category?.name || "Rewario physical card design";
    details.append(swatch, title, description);
    label.append(radio, details);
    designsRoot.append(label);
  });
  const first = designsRoot.querySelector('input[name="cardDesignId"]:checked');
  if (first) designsRoot.querySelector(".surprise-design-option")?.classList.add("is-selected");
  updateCardPreview();
}
async function attachSurpriseRecording(orderId) {
  const recording = getGiftMediaRecording();
  if (!recording) return false;
  if (!recording.sharingConsent) throw new Error("Please confirm that you have permission to share this recording.");
  if (mediaRetryButton) mediaRetryButton.disabled = true;
  if (mediaUploadStatus) mediaUploadStatus.textContent = "Adding your voice or video message…";
  try {
    await uploadServiceMediaRecording(recording.blob, "physical_surprise", orderId, {
      sharingConsent: recording.sharingConsent,
    });
    clearGiftMediaRecording();
    if (mediaUploadStatus) mediaUploadStatus.textContent = "Your message has been added to your card order.";
    if (mediaRetryButton) mediaRetryButton.hidden = true;
    return true;
  } finally {
    if (mediaRetryButton) mediaRetryButton.disabled = false;
  }
}

mediaRetryButton?.addEventListener("click", async () => {
  if (!pendingMediaOrderId || !getGiftMediaRecording()) {
    if (mediaUploadStatus) mediaUploadStatus.textContent = "Please choose or record your message again before retrying.";
    mediaRetryButton.hidden = true;
    return;
  }
  try {
    await attachSurpriseRecording(pendingMediaOrderId);
    announce("Your card order and personal message are saved.");
  } catch {
    if (mediaUploadStatus) mediaUploadStatus.textContent = "Your card order is saved, but the recording could not be added. Please try again.";
    mediaRetryButton.hidden = false;
  }
});


async function showPricePreview(orderId, button, panel) {
  button.disabled = true;
  button.textContent = "Calculating…";
  panel.replaceChildren();
  try {
    const quote = await calculatePhysicalCardPricePreview(orderId);
    const heading = document.createElement("strong");
    heading.textContent = "Your price preview";
    const total = document.createElement("p");
    total.className = "surprise-price-preview-total";
    total.textContent = new Intl.NumberFormat("en-NG", { style: "currency", currency: quote.currencyCode || "NGN" }).format(Number(quote.totalAmountMinor) / 100);
    const validity = document.createElement("p");
    validity.textContent = "This preview is valid until " + new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(new Date(quote.validUntil)) + ".";
    const lines = document.createElement("ul");
    for (const line of quote.lines || []) {
      const item = document.createElement("li");
      item.textContent = line.label + ": " + new Intl.NumberFormat("en-NG", { style: "currency", currency: quote.currencyCode || "NGN" }).format(Number(line.amountMinor) / 100);
      lines.append(item);
    }
    const note = document.createElement("p");
    note.textContent = "Payment is not available yet. Rewario will confirm the order and payment arrangements before production.";
    panel.append(heading, total, validity, lines, note);
    button.textContent = "Refresh price preview";
    announce("Your physical card price preview is ready.");
  } catch (error) {
    const message = document.createElement("p");
    message.textContent = error?.message || "A price preview is not available yet. Rewario will confirm the full price before payment.";
    panel.append(message);
    button.textContent = "Try price preview again";
    announce("Your Rewario Surprise details are saved. The full price will be confirmed before payment.");
  } finally {
    button.disabled = false;
  }
}

function buildPayload() {
  const data = new FormData(form);
  const contactPreference = String(data.get("recipientContactPreference") || "no_advance_call");
  const authorised = data.get("recipientContactAuthorised") === "on";
  if (contactPreference !== "no_advance_call" && !authorised) throw new Error("Please confirm the recipient has authorised a pre-delivery call, or choose no advance call.");
  const payload = {
    recipientName: String(data.get("recipientName") || "").trim(),
    recipientPhone: String(data.get("recipientPhone") || "").trim(),
    deliveryState: String(data.get("deliveryState") || "").trim(),
    deliveryCity: String(data.get("deliveryCity") || "").trim(),
    deliveryAddress: String(data.get("deliveryAddress") || "").trim(),
    cardMessage: String(data.get("cardMessage") || "").trim(),
    recipientContactPreference: contactPreference,
    recipientContactAuthorised: authorised,
    preserveSurprise: data.get("preserveSurprise") === "on",
    revealSenderIdentity: data.get("revealSenderIdentity") === "on",
  };
  const keys = {recipientEmail:"recipientEmail",recipientWhatsapp:"recipientWhatsapp",deliveryArea:"deliveryArea",deliveryLandmark:"deliveryLandmark",deliveryInstructions:"deliveryInstructions",cardSenderDisplayName:"cardSenderDisplayName",cardRecipientDisplayName:"cardRecipientDisplayName"};
  for (const [field, target] of Object.entries(keys)) {
    const value = String(data.get(field) || "").trim();
    if (value) payload[target] = value;
  }
  const design = form.querySelector('input[name="cardDesignId"]:checked')?.value;
  const printOption = form.querySelector('input[name="printOptionId"]:checked')?.value;
  if (!printOption || !catalogue?.print_options?.some(item => item.id === printOption)) throw new Error("Please choose an available paper and finish option.");
  payload.printOptionId = printOption;
  if (!design) throw new Error("Choose the mandatory physical Rewario card design.");
  payload.cardDesignId = design;
  if (!catalogue?.designs?.some(item => item.id === payload.cardDesignId)) throw new Error("Please choose an available card design.");
  return payload;
}
contactSelect.addEventListener("change", () => { consentWrap.hidden = contactSelect.value === "no_advance_call"; });
async function attachSurprisePortrait(orderId, statusNode, retryButton) {
  const file = recipientPortrait.getFile();
  if (!file) throw new Error("Please choose the recipient photo again before retrying.");
  if (!recipientPortrait.hasPermission()) throw new Error("Please confirm permission to use this recipient photo.");
  if (retryButton) retryButton.disabled = true;
  if (statusNode) statusNode.textContent = "Uploading your recipient photo securely…";
  try {
    await uploadRecipientPortrait(file, "physical_surprise", orderId, {
      permissionConsent: recipientPortrait.hasPermission(),
      presentationStyle: recipientPortrait.getPresentationStyle(),
    });
    if (statusNode) statusNode.textContent = "Your recipient photo is uploaded and queued for review. It will not be sent to print until approved and included in a secure print proof.";
    if (retryButton) retryButton.hidden = true;
  } finally {
    if (retryButton) retryButton.disabled = false;
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (orderDraftCreated) return;
  if (document.querySelector("#gift-media-start")?.disabled) {
    announce("Please finish your recording before saving the card order.", true);
    return;
  }
  submit.disabled = true; result.hidden = true; announce("Preparing your Rewario Surprise…");
  try {
    const user = await getVerifiedUser();
    if (!user) throw new Error("Please sign in to prepare a Rewario Surprises order.");
    if (!recipientPortrait.hasPermission()) throw new Error("Please confirm that you have permission to use the recipient photo, or remove the photo to continue.");
    const recording = getGiftMediaRecording();
    if (recording && !recording.sharingConsent) throw new Error("Please confirm that you have permission to share this recording.");
    const cardPayload = buildPayload();
    if (!currentDeliveryQuote || currentDeliveryQuoteKey !== deliveryLocationKey()) {
      await checkSurpriseDelivery();
    }
    const productLines = [...selectedMarketplaceProducts.values()];
    const order = productLines.length
      ? await createPhysicalProductOrderDraft(cardPayload, productLines, newSurpriseOrderIdempotencyKey())
      : await createPhysicalCardOrderDraft(cardPayload, newSurpriseOrderIdempotencyKey());
    if (typeof order.order_id !== "string" || !/^[0-9a-f-]{36}$/i.test(order.order_id)) {
      throw new Error("Your card order could not be confirmed. Please contact Rewario Support before trying again.");
    }
    pendingMediaOrderId = order.order_id;
    orderDraftCreated = true;
    result.hidden = false; result.replaceChildren();
    const heading = document.createElement("strong"); heading.textContent = "Your card details are saved";
    const reference = document.createElement("p"); reference.textContent = "Reference: " + String(order.order_reference || "Pending reference");
    const explanation = document.createElement("p"); explanation.textContent = "We will confirm your chosen design, delivery details and full price before you pay.";
    result.append(heading, reference, explanation);
    const quoteButton = document.createElement("button"); quoteButton.type = "button"; quoteButton.className = "button button-secondary"; quoteButton.textContent = "View price preview";
    const quotePanel = document.createElement("div"); quotePanel.className = "surprise-price-preview"; quotePanel.setAttribute("aria-live", "polite");
    quoteButton.addEventListener("click", () => void showPricePreview(order.order_id, quoteButton, quotePanel));
    result.append(quoteButton, quotePanel);
    if (recipientPortrait.hasPhoto()) {
      const portraitStatus = document.createElement("p");
      portraitStatus.setAttribute("role", "status");
      portraitStatus.setAttribute("aria-live", "polite");
      const portraitRetry = document.createElement("button");
      portraitRetry.type = "button";
      portraitRetry.className = "button button-secondary";
      portraitRetry.textContent = "Retry recipient photo upload";
      portraitRetry.hidden = true;
      portraitRetry.addEventListener("click", async () => {
        try { await attachSurprisePortrait(order.order_id, portraitStatus, portraitRetry); }
        catch (error) {
          portraitStatus.textContent = error?.message || "The photo could not be uploaded. Please try again.";
          portraitRetry.hidden = false;
        }
      });
      result.append(portraitStatus, portraitRetry);
      try {
        await attachSurprisePortrait(order.order_id, portraitStatus, portraitRetry);
      } catch (portraitError) {
        portraitStatus.textContent = portraitError?.message || "Your card order is saved, but the recipient photo still needs to be uploaded.";
        portraitRetry.hidden = false;
      }
    }
    if (recording) {
      try {
        await attachSurpriseRecording(order.order_id);
        announce("Your Rewario Surprise details and personal message have been saved. We will confirm the full price before payment.");
      } catch {
        if (mediaUploadStatus) mediaUploadStatus.textContent = "Your card order is saved, but your recording still needs to be added.";
        if (mediaRetryButton) mediaRetryButton.hidden = false;
        announce("Your card details are saved. Please try adding your recording again.", true);
      }
    } else {
      if (mediaUploadStatus) mediaUploadStatus.textContent = "Your card details are saved. You can still add a personal voice or video message before payment.";
      if (mediaRetryButton) { mediaRetryButton.textContent = "Add a recording to my card"; mediaRetryButton.hidden = false; }
      announce("Your Rewario Surprise details have been saved. We will confirm the full price before payment.");
    }
    submit.disabled = true;
  } catch (error) {
    announce(error?.message || "We couldn't save your card details. Please try again or contact Rewario Support.", true);
    submit.disabled = false;
  }
});
(async function initialise() {
  try { catalogue = await listPhysicalCardCatalogue(); renderDesigns(catalogue); renderPrintOptions(catalogue); if (catalogue.designs.length && catalogue.print_options.length) submit.disabled = true; }
  catch (error) { designsRoot.textContent = "Our card designs are not available just yet. Please try again later."; submit.disabled = true; }
})();
