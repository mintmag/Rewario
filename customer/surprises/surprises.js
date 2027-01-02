import { getVerifiedUser } from "/js/auth.js";
import { listPhysicalCardCatalogue, createPhysicalCardOrderDraft, newSurpriseOrderIdempotencyKey, calculatePhysicalCardPricePreview } from "/js/services/surprise.service.js";
import { bindMessageStudio } from "/js/message-studio.js";
import { getGiftMediaRecording, clearGiftMediaRecording } from "/js/media-studio.js";
import { uploadServiceMediaRecording, uploadRecipientPortrait } from "/js/services/media.service.js";
import { bindRecipientPortrait } from "/js/recipient-portrait-ui.js";
import { listMarketplaceCatalogue, listMarketplaceProductStores } from "/js/services/marketplace.service.js";

const form = document.querySelector("#surprise-order-form");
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
const previewRecipient = document.querySelector("#surprise-preview-recipient-name");
const previewDedication = document.querySelector("#surprise-preview-dedication");
const previewDesign = document.querySelector("#surprise-preview-design");
const previewMessageInput = document.querySelector("#surprise-card-message");
const previewSenderInput = document.querySelector("#surprise-sender-name");
const previewRecipientInput = document.querySelector("#surprise-recipient-name");
const previewDedicationInput = document.querySelector("#surprise-card-dedication");
function updateCardPreview() {
  if (previewMessage && previewMessageInput) previewMessage.textContent = previewMessageInput.value.trim() || "Your personal message will appear here.";
  if (previewSender && previewSenderInput) previewSender.textContent = previewSenderInput.value.trim() || "With love";
  if (previewRecipient && previewRecipientInput) previewRecipient.textContent = previewRecipientInput.value.trim() || "Someone special";
  if (previewDedication && previewDedicationInput) previewDedication.textContent = previewDedicationInput.value.trim();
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
previewRecipientInput?.addEventListener("input", updateCardPreview);
previewDedicationInput?.addEventListener("input", updateCardPreview);

function announce(message, error = false) {
  status.textContent = message;
  status.dataset.kind = error ? "error" : "info";
}

const addProductToggle = document.querySelector("#surprise-add-product");
const productPicker = document.querySelector("#surprise-product-picker");
const productSelect = document.querySelector("#surprise-product-select");
const productStateSelect = document.querySelector("#surprise-product-state");
const productStoreSelect = document.querySelector("#surprise-product-store");
const productQuantityInput = document.querySelector("#surprise-product-quantity");
const productStatus = document.querySelector("#surprise-product-status");
const deliveryStateInput = document.querySelector("#surprise-state");
let eligibleMarketplaceProducts = [];
let selectedProductStoreData = null;

function resetSelect(select, placeholder, disabled = true) {
  if (!select) return;
  select.replaceChildren();
  const option = document.createElement("option");
  option.value = "";
  option.textContent = placeholder;
  select.append(option);
  select.disabled = disabled;
}
function formatNairaMinor(value) {
  try {
    return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" })
      .format(Number(value) / 100);
  } catch {
    return "Price to be confirmed";
  }
}
async function loadEligibleMarketplaceProducts() {
  if (!productSelect) return;
  productStatus.textContent = "Loading approved marketplace products…";
  resetSelect(productSelect, "Loading eligible products…", true);
  const catalogueData = await listMarketplaceCatalogue({ offset: 0 });
  eligibleMarketplaceProducts = (catalogueData.products || []).filter(product =>
    product && product.gift_eligible === true && product.type === "physical"
  );
  resetSelect(productSelect, eligibleMarketplaceProducts.length ? "Choose a product" : "No eligible products are listed yet", false);
  for (const product of eligibleMarketplaceProducts) {
    const option = document.createElement("option");
    option.value = product.id;
    option.textContent = [product.name, product.brand].filter(Boolean).join(" · ");
    productSelect.append(option);
  }
  productStatus.textContent = eligibleMarketplaceProducts.length
    ? "Choose an item. Rewario will confirm an approved partner listing in the recipient's state."
    : "No approved physical marketplace products are currently listed for gifting. You can still send the physical card on its own.";
}
async function loadProductStates(productId) {
  resetSelect(productStateSelect, "Loading partner states…", true);
  resetSelect(productStoreSelect, "Choose a state first", true);
  selectedProductStoreData = null;
  const data = await listMarketplaceProductStores({ productId });
  resetSelect(productStateSelect, "Choose a partner state", false);
  for (const state of data.locations?.states || []) {
    const option = document.createElement("option");
    option.value = state.code;
    option.textContent = state.name;
    option.dataset.name = state.name;
    productStateSelect.append(option);
  }
  productStatus.textContent = "Choose a partner state. The physical product and card must be delivered within the same launched state.";
}
async function loadProductStores(productId, stateCode) {
  resetSelect(productStoreSelect, "Loading approved partner stores…", true);
  selectedProductStoreData = null;
  const data = await listMarketplaceProductStores({ productId, stateCode });
  const stores = (data.stores || []).filter(store =>
    store.gift_order_supported === true &&
    Array.isArray(store.fulfilment_modes) &&
    store.fulfilment_modes.some(mode => mode === "collection" || mode === "delivery")
  );
  resetSelect(productStoreSelect, stores.length ? "Choose a partner store" : "No eligible partner listing in this state", false);
  for (const store of stores) {
    const option = document.createElement("option");
    option.value = store.listing_id;
    option.textContent = [store.merchant?.name, store.store?.name, formatNairaMinor(store.price?.amount_minor)].filter(Boolean).join(" · ");
    productStoreSelect.append(option);
  }
  selectedProductStoreData = { productId, stateCode, stores };
  const chosenState = productStateSelect?.selectedOptions?.[0]?.dataset?.name || "";
  if (deliveryStateInput && chosenState) deliveryStateInput.value = chosenState;
  productStatus.textContent = stores.length
    ? "Rewario will coordinate collection/procurement from the selected approved partner and deliver the item with your card. The final item price is checked again at checkout."
    : "There is no currently eligible, freshly confirmed partner listing in this state. Choose another state or send the card on its own.";
}
addProductToggle?.addEventListener("change", async () => {
  const enabled = addProductToggle.checked;
  if (productPicker) productPicker.hidden = !enabled;
  if (!enabled) {
    resetSelect(productSelect, "Choose a product", false);
    resetSelect(productStateSelect, "Choose a product first", true);
    resetSelect(productStoreSelect, "Choose a state first", true);
    selectedProductStoreData = null;
    productStatus.textContent = "The physical card will be sent on its own.";
    return;
  }
  try {
    await loadEligibleMarketplaceProducts();
  } catch (error) {
    productStatus.textContent = error?.message || "Approved marketplace products could not be loaded. Please try again.";
  }
});
productSelect?.addEventListener("change", async () => {
  const productId = productSelect.value;
  resetSelect(productStateSelect, "Choose a product first", true);
  resetSelect(productStoreSelect, "Choose a state first", true);
  selectedProductStoreData = null;
  if (!productId) return;
  try {
    await loadProductStates(productId);
  } catch (error) {
    productStatus.textContent = error?.message || "Partner availability could not be loaded.";
  }
});
productStateSelect?.addEventListener("change", async () => {
  const productId = productSelect?.value;
  const stateCode = productStateSelect.value;
  if (!productId || !stateCode) return;
  try {
    await loadProductStores(productId, stateCode);
  } catch (error) {
    resetSelect(productStoreSelect, "Partner stores could not be loaded", true);
    productStatus.textContent = error?.message || "Partner stores could not be loaded.";
  }
});
productStoreSelect?.addEventListener("change", () => {
  const store = selectedProductStoreData?.stores?.find(item => item.listing_id === productStoreSelect.value);
  if (!store) return;
  productStatus.textContent = "Selected " + store.merchant.name + " · " + store.store.name + " · " +
    formatNairaMinor(store.price.amount_minor) + ". Rewario will deliver the product with your physical card.";
});
deliveryStateInput?.addEventListener("input", () => {
  const selectedStateName = productStateSelect?.selectedOptions?.[0]?.dataset?.name || "";
  if (addProductToggle?.checked && selectedStateName &&
      deliveryStateInput.value.trim().toLowerCase() !== selectedStateName.trim().toLowerCase()) {
    resetSelect(productStoreSelect, "Choose the partner state again", true);
    selectedProductStoreData = null;
    productStatus.textContent = "The recipient's delivery state changed. Reconfirm a partner listing in the new state.";
  }
});

function renderPrintOptions(data) {
  if (!printOptionsRoot) return;
  printOptionsRoot.replaceChildren();
  const options = Array.isArray(data.print_options) ? data.print_options : [];
  if (!options.length) {
    const empty = document.createElement("p");
    empty.className = "surprise-muted";
    empty.textContent = "No production-ready paper or finish options are currently available. Please check back when stock is confirmed.";
    printOptionsRoot.append(empty);
    if (printSelectionStatus) printSelectionStatus.textContent = "Order submission is unavailable until a print option is ready.";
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
      if (printSelectionStatus) printSelectionStatus.textContent = "Selected: " + option.name + " · " + (option.size?.label || "Card size") + ". Final price will be confirmed in your quote.";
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
    tag.textContent = option.premium ? "Premium finish" : "Signature finish";
    details.append(heading, meta, description, dimensions, tag);
    label.append(radio, details);
    printOptionsRoot.append(label);
  }
  if (submit) submit.disabled = true;
  if (printSelectionStatus) printSelectionStatus.textContent = "Choose one available paper and finish option to continue.";
}

function renderDesigns(data) {
  if (!data.designs.length) {
    designsRoot.textContent = "No physical card designs are currently available. You can review this service, but cannot submit an order until a design is available.";
    submit.disabled = true;
    return;
  }
  designsRoot.replaceChildren();
  const addOption = (id, titleText, detailText, selected = false) => {
    const label = document.createElement("label");
    label.className = "surprise-design-option";
    const radio = document.createElement("input");
    radio.type = "radio"; radio.name = "cardDesignId"; radio.value = id; radio.checked = selected;
    radio.addEventListener("change", updateCardPreview);
    const details = document.createElement("span");
    const title = document.createElement("strong"); title.textContent = titleText;
    const description = document.createElement("small"); description.textContent = detailText;
    details.append(title, description); label.append(radio, details); designsRoot.append(label);
  };
  addOption("", "Let Rewario recommend a design", "Our team will confirm the available design before production.", true);
  data.designs.forEach(design => addOption(design.id, design.name, design.description || design.category?.name || "Rewario physical card design"));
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
    for (const item of quote.productItems || []) {
      const line = document.createElement("li");
      line.textContent = item.name + " × " + item.quantity + " · " + item.merchantName + ": " +
        new Intl.NumberFormat("en-NG", { style: "currency", currency: quote.currencyCode || "NGN" }).format(Number(item.lineTotalMinor) / 100);
      lines.append(line);
    }
    if (Number(quote.productSubtotalMinor || 0) > 0) {
      const subtotal = document.createElement("li");
      subtotal.textContent = "Merchant product subtotal: " +
        new Intl.NumberFormat("en-NG", { style: "currency", currency: quote.currencyCode || "NGN" }).format(Number(quote.productSubtotalMinor) / 100);
      lines.append(subtotal);
    }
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
    announce("Your card details are saved. The full price will be confirmed before payment.");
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
    cardDedication: String(data.get("cardDedication") || "").trim(),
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

  try {
    const saved = JSON.parse(localStorage.getItem("rewario.card-design.v1") || "null");
    const d = saved?.design;
    const themes = ["romantic","birthday","corporate","celebration","minimal","elegant"];
    const palettes = ["champagne","burgundy","emerald","blush","ivory","midnight","crimson","lavender","ocean","onyx","sage"];
    const elements = ["rose","tulip","sunflower","lily","heart","ribbon","petals","stars","confetti","leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"];
    if (d && themes.includes(d.theme) && palettes.includes(d.palette) &&
        Array.isArray(d.elements) && d.elements.length <= 10 && d.elements.every(x => elements.includes(x)) &&
        ["balanced","upper-left","upper-right","center"].includes(d.heartPlacement) &&
         ["balanced","top","bottom","upper-left","upper-right","lower-left","lower-right"].includes(d.flowerPlacement || "balanced") &&
        Number.isInteger(d.heartCount) && d.heartCount >= 0 && d.heartCount <= 8 &&
        Number.isInteger(d.roseCount) && d.roseCount >= 0 && d.roseCount <= 8 &&
        Number.isFinite(d.roseScale) && d.roseScale >= .65 && d.roseScale <= 1.8) {
      payload.cardDesign = {
        theme:d.theme,palette:d.palette,elements:[...new Set(d.elements)],
        heartPlacement:d.heartPlacement,flowerPlacement:d.flowerPlacement || "balanced",heartCount:d.heartCount,roseCount:d.roseCount,roseScale:d.roseScale
      };
    }
  } catch { /* An absent or outdated saved design does not block the order. */ }

  const design = form.querySelector('input[name="cardDesignId"]:checked')?.value;
  const printOption = form.querySelector('input[name="printOptionId"]:checked')?.value;
  if (!printOption || !catalogue?.print_options?.some(item => item.id === printOption)) throw new Error("Please choose an available paper and finish option.");
  payload.printOptionId = printOption;
  if (design) payload.cardDesignId = design;
  if (payload.cardDesignId && !catalogue?.designs?.some(item => item.id === payload.cardDesignId)) throw new Error("Please choose an available card design.");
  if (addProductToggle?.checked) {
    const listingId = productStoreSelect?.value;
    const quantity = Number(productQuantityInput?.value || 1);
    if (!listingId || !selectedProductStoreData?.stores?.some(item => item.listing_id === listingId)) {
      throw new Error("Please choose an approved partner listing, or untick the option to send the card on its own.");
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new Error("Product quantity must be between 1 and 10.");
    payload.productListingId = listingId;
    payload.productQuantity = quantity;
  }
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
  submit.disabled = true; result.hidden = true; announce("Saving your card details…");
  try {
    const user = await getVerifiedUser();
    if (!user) throw new Error("Please sign in to prepare a Rewario Surprises order.");
    if (!recipientPortrait.hasPermission()) throw new Error("Please confirm that you have permission to use the recipient photo, or remove the photo to continue.");
    const recording = getGiftMediaRecording();
    if (recording && !recording.sharingConsent) throw new Error("Please confirm that you have permission to share this recording.");
    const order = await createPhysicalCardOrderDraft(buildPayload(), newSurpriseOrderIdempotencyKey());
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
        announce("Your card details and personal message have been saved. We will confirm the full price before payment.");
      } catch {
        if (mediaUploadStatus) mediaUploadStatus.textContent = "Your card order is saved, but your recording still needs to be added.";
        if (mediaRetryButton) mediaRetryButton.hidden = false;
        announce("Your card details are saved. Please try adding your recording again.", true);
      }
    } else {
      if (mediaUploadStatus) mediaUploadStatus.textContent = "Your card details are saved. You can still add a personal voice or video message before payment.";
      if (mediaRetryButton) { mediaRetryButton.textContent = "Add a recording to my card"; mediaRetryButton.hidden = false; }
      announce("Your card details have been saved. We will confirm the full price before payment.");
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
