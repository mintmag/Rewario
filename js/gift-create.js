import { getVerifiedUser } from "./auth.js";
import { getSupabaseClient } from "./supabase.js";
import { watchForSignOut } from "./session-guard.js";
import { EdgeFunctionError } from "./services/edge-functions.js";
import { createGiftDraft, listGiftCardCatalogue, newGiftDraftIdempotencyKey } from "./services/gift.service.js";
import { bindMessageStudio } from "./message-studio.js";
import { bindRecipientPortrait } from "./recipient-portrait-ui.js";
import { getGiftMediaRecording, clearGiftMediaRecording } from "./media-studio.js";
import { uploadGiftMediaRecording, uploadRecipientPortrait } from "./services/media.service.js";

const form = document.querySelector("#gift-create-form");
const formPanel = document.querySelector("#gift-form-panel");
const pendingPanel = document.querySelector("#gift-pending-panel");
const status = document.querySelector("#gift-create-status");
const PENDING_KEY = "rewario.pending-gift-checkout.v1";
const DRAFT_KEY = "rewario.gift-draft-idempotency.v1";
const pendingMediaStatus = document.querySelector("#pending-gift-media-status");
const retryMediaButton = document.querySelector("#pending-gift-media-retry");
let pendingMediaGiftId = null;

function announce(message, kind = "info") {
  if (!status) return;
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}
function readPending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(PENDING_KEY) || "null");
    if (value && typeof value.giftId === "string" &&
        typeof value.giftReference === "string" &&
        typeof value.amount === "string") return value;
  } catch { /* Ignore invalid tab-local state. */ }
  return null;
}
function writePending(value) {
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(value));
}
function showPending(value) {
  formPanel.hidden = true;
  pendingPanel.hidden = false;
  pendingMediaGiftId = value.giftId;
  if (retryMediaButton) retryMediaButton.hidden = true;
  if (retryPortraitButton) retryPortraitButton.hidden = true;
  if (pendingMediaStatus) pendingMediaStatus.textContent = "";
  const reference = document.querySelector("#pending-gift-reference");
  const amount = document.querySelector("#pending-gift-amount");
  if (reference) reference.textContent = value.giftReference || "Created";
  if (amount) amount.textContent = "₦" + (value.amount || "");
}

async function attachCurrentRecording(giftId) {
  const recording = getGiftMediaRecording();
  if (!recording) return false;
  if (!recording.sharingConsent) {
    throw new Error("Please confirm that you have permission to share this recording.");
  }
  if (retryMediaButton) retryMediaButton.disabled = true;
  if (pendingMediaStatus) pendingMediaStatus.textContent = "Adding your recording to the gift…";
  try {
    await uploadGiftMediaRecording(recording.blob, giftId, {
      sharingConsent: recording.sharingConsent
    });
    clearGiftMediaRecording();
    if (pendingMediaStatus) pendingMediaStatus.textContent = "Your voice or video message has been added to the gift.";
    if (retryMediaButton) retryMediaButton.hidden = true;
    return true;
  } finally {
    if (retryMediaButton) retryMediaButton.disabled = false;
  }
}

const retryPortraitButton = document.querySelector("#pending-gift-portrait-retry");
async function attachCurrentPortrait(giftId) {
  const file = recipientPortrait.getFile();
  if (!file) throw new Error("Please choose the recipient photo again before retrying.");
  if (!recipientPortrait.hasPermission()) throw new Error("Please confirm permission to use this recipient photo.");
  if (retryPortraitButton) retryPortraitButton.disabled = true;
  if (pendingMediaStatus) pendingMediaStatus.textContent = "Uploading your recipient photo securely…";
  try {
    await uploadRecipientPortrait(file, "digital_gift", giftId, {
      permissionConsent: recipientPortrait.hasPermission(),
      presentationStyle: recipientPortrait.getPresentationStyle(),
    });
    if (pendingMediaStatus) pendingMediaStatus.textContent = "Your recipient photo is uploaded and queued for review. It will appear only after approval and card-rendering access are enabled.";
    if (retryPortraitButton) retryPortraitButton.hidden = true;
  } finally {
    if (retryPortraitButton) retryPortraitButton.disabled = false;
  }
}
retryPortraitButton?.addEventListener("click", async () => {
  if (!pendingMediaGiftId) return;
  try {
    await attachCurrentPortrait(pendingMediaGiftId);
  } catch (error) {
    if (pendingMediaStatus) pendingMediaStatus.textContent = error?.message || "The photo could not be uploaded. Please try again.";
    retryPortraitButton.hidden = false;
  }
});

retryMediaButton?.addEventListener("click", async () => {
  if (!pendingMediaGiftId || !getGiftMediaRecording()) {
    if (pendingMediaStatus) pendingMediaStatus.textContent = "Please return to your gift form and choose your recording again.";
    retryMediaButton.hidden = true;
    return;
  }
  try {
    await attachCurrentRecording(pendingMediaGiftId);
    announce("Your recording has been added to your gift.", "success");
  } catch {
    if (pendingMediaStatus) pendingMediaStatus.textContent = "We couldn't add the recording just now. Please try again.";
    announce("Your gift is saved. Your recording still needs to be added.", "error");
    retryMediaButton.hidden = false;
  }
});


const recipientPortrait = bindRecipientPortrait({
  input: document.querySelector("#gift-recipient-portrait"),
  preview: document.querySelector("#gift-recipient-portrait-preview"),
  status: document.querySelector("#gift-recipient-portrait-status"),
  removeButton: document.querySelector("#gift-recipient-portrait-remove"),
  consent: document.querySelector("#gift-recipient-portrait-consent"),
  layout: document.querySelector("#gift-portrait-layout"),
});


const CARD_DESIGN_KEY = "rewario.card-design.v1";
const savedDesignNotice = document.querySelector("#saved-card-design-status");
function readSavedCardDesign() {
  try {
    const saved = JSON.parse(localStorage.getItem(CARD_DESIGN_KEY) || "null");
    const design = saved?.design;
    const themes = ["romantic", "birthday", "corporate", "celebration", "minimal", "elegant"];
    const palettes = ["champagne", "burgundy", "emerald", "blush", "ivory", "midnight", "crimson", "lavender", "ocean", "onyx", "sage"];
    const allowed = ["rose", "tulip", "sunflower", "lily", "heart", "ribbon", "petals", "stars", "confetti", "leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"];
    if (!design || !themes.includes(design.theme) || !palettes.includes(design.palette) ||
        !Array.isArray(design.elements) || design.elements.some((item) => !allowed.includes(item)) ||
        !["balanced", "upper-left", "upper-right", "center"].includes(design.heartPlacement) ||
        !["balanced","top","bottom","upper-left","upper-right","lower-left","lower-right"].includes(design.flowerPlacement || "balanced") ||
        !Number.isFinite(design.roseScale) || design.roseScale < .65 || design.roseScale > 1.8 ||
        !Number.isInteger(design.heartCount) || design.heartCount < 0 || design.heartCount > 8 ||
        !Number.isInteger(design.roseCount) || design.roseCount < 0 || design.roseCount > 8) return {};
    if (savedDesignNotice) { savedDesignNotice.textContent = "Your " + design.theme + " " + design.palette + " card design has been saved. Continue with your gift details."; savedDesignNotice.hidden = false; }
    return { card_design: {
      theme: design.theme, palette: design.palette, elements: [...new Set(design.elements)],
      heart_placement: design.heartPlacement, flower_placement: design.flowerPlacement || "balanced", heart_count: design.heartCount, rose_count: design.roseCount, rose_scale: design.roseScale
    }};
  } catch { return {}; }
}
let savedComposerDesign = readSavedCardDesign();

const CARD_CATALOGUE_SELECTION_KEY = "rewario.gift-card-catalogue-selection.v1";
const cardCatalogueRoot = document.querySelector("[data-gift-card-catalogue]");
const cardSearchInput = document.querySelector("#gift-card-search");
const cardCategorySelect = document.querySelector("#gift-card-category");
const cardGrid = document.querySelector("#gift-card-grid");
const cardStudioEmpty = document.querySelector("#gift-card-studio-empty");
const cardCatalogueStatus = document.querySelector("#gift-card-catalogue-status");
const cardSelectedStatus = document.querySelector("#gift-card-selected-status");
const cardSelectionClear = document.querySelector("#gift-card-selection-clear");
const cardLoadMore = document.querySelector("#gift-card-load-more");
let selectedCatalogueDesignId = sessionStorage.getItem(CARD_CATALOGUE_SELECTION_KEY) || "";
let catalogueHasDesigns = false;
let catalogueOffset = 0;
let catalogueHasMore = false;
let catalogueCategoriesLoaded = false;
let catalogueSearchTimer = null;
let catalogueRequestNumber = 0;

function setCardSelection(design) {
  selectedCatalogueDesignId = design?.id || "";
  if (selectedCatalogueDesignId) sessionStorage.setItem(CARD_CATALOGUE_SELECTION_KEY, selectedCatalogueDesignId);
  else sessionStorage.removeItem(CARD_CATALOGUE_SELECTION_KEY);
  if (selectedCatalogueDesignId) {
    localStorage.removeItem(CARD_DESIGN_KEY);
    savedComposerDesign = {};
    if (savedDesignNotice) savedDesignNotice.hidden = true;
    if (cardSelectedStatus) {
      cardSelectedStatus.textContent = "Your selected card: " + design.name + ". The Rewario Signature envelope remains included.";
      cardSelectedStatus.hidden = false;
    }
  } else if (cardSelectedStatus) {
    cardSelectedStatus.textContent = "";
    cardSelectedStatus.hidden = true;
  }
  if (cardSelectionClear) cardSelectionClear.hidden = !selectedCatalogueDesignId;
  cardGrid?.querySelectorAll("[data-card-design-id]").forEach((button) => {
    const selected = button.dataset.cardDesignId === selectedCatalogueDesignId;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  });
}

function createCardDesignTile(design) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "gift-card-tile";
  button.dataset.cardDesignId = design.id;
  button.setAttribute("aria-pressed", design.id === selectedCatalogueDesignId ? "true" : "false");
  if (design.id === selectedCatalogueDesignId) button.classList.add("is-selected");
  const image = document.createElement("img");
  image.src = design.preview_url;
  image.alt = design.name + " card design";
  image.loading = "lazy";
  image.decoding = "async";
  const details = document.createElement("span");
  details.className = "gift-card-tile__details";
  const name = document.createElement("strong");
  name.textContent = design.name;
  const category = document.createElement("small");
  category.textContent = design.category?.name || "Rewario collection";
  details.append(name, category);
  button.append(image, details);
  button.addEventListener("click", () => setCardSelection(design));
  return button;
}

async function loadCardCatalogue({ reset = false } = {}) {
  if (!cardCatalogueRoot || !cardGrid || !cardCatalogueStatus) return;
  const requestNumber = ++catalogueRequestNumber;
  if (reset) {
    catalogueOffset = 0;
    cardGrid.replaceChildren();
    cardCatalogueStatus.textContent = "Finding the right card designs…";
  }
  if (cardLoadMore) cardLoadMore.disabled = true;
  try {
    const result = await listGiftCardCatalogue({
      q: cardSearchInput?.value || "",
      category: cardCategorySelect?.value || "",
      offset: catalogueOffset,
    });
    if (requestNumber !== catalogueRequestNumber) return;
    if (!catalogueCategoriesLoaded && cardCategorySelect) {
      for (const category of result.categories) {
        const option = document.createElement("option");
        option.value = category.category_code;
        option.textContent = category.category_name;
        cardCategorySelect.append(option);
      }
      catalogueCategoriesLoaded = true;
    }
    if (reset && !(cardSearchInput?.value || "") && !(cardCategorySelect?.value || "")) {
      catalogueHasDesigns = result.designs.length > 0 || result.page?.has_more === true;
    }
    result.designs.forEach((design) => cardGrid.append(createCardDesignTile(design)));
    catalogueOffset += result.designs.length;
    catalogueHasMore = result.page?.has_more === true;
    if (result.designs.length) {
      cardCatalogueStatus.textContent = result.designs.length + " card design" + (result.designs.length === 1 ? "" : "s") + " shown. Choose one to continue.";
    } else if (reset) {
      cardCatalogueStatus.textContent = "No finished cards match this search yet. Try another occasion or search term.";
    } else {
      cardCatalogueStatus.textContent = "You have reached the end of this collection.";
    }
    if (cardStudioEmpty) cardStudioEmpty.hidden = catalogueHasDesigns;
    if (cardLoadMore) cardLoadMore.hidden = !catalogueHasMore;
    cardGrid.querySelectorAll("[data-card-design-id]").forEach((button) => {
      const selected = button.dataset.cardDesignId === selectedCatalogueDesignId;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    });
  } catch (error) {
    if (requestNumber !== catalogueRequestNumber) return;
    cardCatalogueStatus.textContent = error?.message || "The card collection could not be loaded. Please try again.";
    if (cardLoadMore) cardLoadMore.hidden = true;
  } finally {
    if (requestNumber === catalogueRequestNumber && cardLoadMore) cardLoadMore.disabled = false;
  }
}

cardSearchInput?.addEventListener("input", () => {
  window.clearTimeout(catalogueSearchTimer);
  catalogueSearchTimer = window.setTimeout(() => loadCardCatalogue({ reset: true }), 250);
});
cardCategorySelect?.addEventListener("change", () => loadCardCatalogue({ reset: true }));
cardLoadMore?.addEventListener("click", () => loadCardCatalogue());
cardSelectionClear?.addEventListener("click", () => setCardSelection(null));
if (selectedCatalogueDesignId && cardSelectedStatus) {
  cardSelectedStatus.textContent = "A card selection is saved for this gift. It will be revalidated before the gift is created.";
  cardSelectedStatus.hidden = false;
  if (cardSelectionClear) cardSelectionClear.hidden = false;
}

function optional(formData, key, payloadKey = key) {
  const value = String(formData.get(key) || "").trim();
  if (value) return { [payloadKey]: value };
  return {};
}
function buildPayload() {
  const data = new FormData(form);
  const amount = String(data.get("amount") || "").trim();
  const message = String(data.get("sender_message") || "").trim();
  if (!message) throw new Error("Write a personal message for the recipient before saving your gift.");
  if (catalogueHasDesigns && !selectedCatalogueDesignId && !savedComposerDesign.card_design) throw new Error("Choose a finished card from the Rewario collection before saving your gift.");
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    throw new Error("Enter a valid positive gift amount in naira, using up to two decimal places.");
  }
  const mode = String(data.get("sender_display_mode") || "named");
  const companyName = String(data.get("company_name") || "").trim();
  if (mode === "company" && !companyName) throw new Error("Enter the company name for company display mode.");
  const whatsapp = String(data.get("recipient_whatsapp_phone") || "").trim();
  const sms = String(data.get("recipient_sms_phone") || "").trim();
  const consent = data.get("recipient_notification_consent") === "on";
  if (!whatsapp || !sms) throw new Error("Enter both the recipient WhatsApp number and SMS phone number.");

  const payload = {
    amount,
    ...(message ? { sender_message: message } : {}),
    ...(selectedCatalogueDesignId ? { card_design_id: selectedCatalogueDesignId } : savedComposerDesign),
    sender_display_mode: mode,
    recipient_notification_consent: consent,
    ...optional(data, "recipient_name"),
    ...optional(data, "recipient_email"),
    ...optional(data, "recipient_whatsapp_phone"),
    ...optional(data, "recipient_sms_phone"),
  };
  if (mode !== "anonymous") Object.assign(payload, optional(data, "sender_display_name"));
  if (mode === "company") {
    Object.assign(payload, optional(data, "company_name"));
    Object.assign(payload, optional(data, "company_logo_url"));
  }
  const scheduled = String(data.get("scheduled_delivery_at") || "").trim();
  if (scheduled) {
    const date = new Date(scheduled);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
      throw new Error("Choose a future delivery date and time.");
    }
    payload.scheduled_delivery_at = date.toISOString();
  }
  return payload;
}

if (cardCatalogueRoot) loadCardCatalogue({ reset: true });

if (form) {
  const mode = form.elements.namedItem("sender_display_mode");
  const senderName = document.querySelector("#sender-name-field");
  const companyFields = document.querySelector("#company-fields");
  const syncDisplayMode = () => {
    const company = mode.value === "company";
    const anonymous = mode.value === "anonymous";
    if (senderName) senderName.hidden = anonymous || company;
    if (companyFields) companyFields.hidden = !company;
  };
  mode.addEventListener("change", syncDisplayMode);
  syncDisplayMode();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    announce("Saving your gift details…");
    try {
      const payload = buildPayload();
      if (recipientPortrait.hasPhoto() && !recipientPortrait.hasPermission()) {
        throw new Error("Please confirm that you have permission to use the recipient photo, or remove the photo to continue.");
      }
      const recording = getGiftMediaRecording();
      if (recording && !recording.sharingConsent) {
        throw new Error("Please confirm that you have permission to share this recording.");
      }
      const key = sessionStorage.getItem(DRAFT_KEY) || newGiftDraftIdempotencyKey();
      sessionStorage.setItem(DRAFT_KEY, key);
      const gift = await createGiftDraft(payload, key);
      const pending = {
        giftId: gift.gift_id,
        giftReference: gift.gift_reference,
        amount: gift.amount,
        fundingStatus: "unfunded",
        createdAt: new Date().toISOString(),
      };
      writePending(pending);
      sessionStorage.removeItem(DRAFT_KEY);
      sessionStorage.removeItem(CARD_CATALOGUE_SELECTION_KEY);
      localStorage.removeItem(CARD_DESIGN_KEY);
      showPending(pending);
      if (recipientPortrait.hasPhoto()) {
        try {
          await uploadRecipientPortrait(recipientPortrait.getFile(), "digital_gift", gift.gift_id, {
            permissionConsent: recipientPortrait.hasPermission(),
            presentationStyle: recipientPortrait.getPresentationStyle(),
          });
          if (pendingMediaStatus) pendingMediaStatus.textContent = "Your recipient photo has been securely uploaded and queued for review. It will not appear until approved.";
        } catch (portraitError) {
          if (pendingMediaStatus) pendingMediaStatus.textContent = portraitError?.message || "Your gift is saved, but the recipient photo still needs to be uploaded.";
          if (retryPortraitButton) retryPortraitButton.hidden = false;
        }
      }
      if (recording) {
        try {
          await attachCurrentRecording(gift.gift_id);
          announce("Your gift details and recording have been saved. Payment is not available yet; no money has been collected.", "success");
        } catch {
          if (pendingMediaStatus) pendingMediaStatus.textContent = "Your gift details are saved, but your recording could not be added. You can try again below.";
          if (retryMediaButton) retryMediaButton.hidden = false;
          announce("Your gift details are saved. Your recording still needs to be added.", "error");
        }
      } else {
        announce("Your gift draft has been saved. Payment is not available yet; no money has been collected.", "success");
      }
    } catch (error) {
      if (error instanceof EdgeFunctionError && error.status >= 400 && error.status < 500 &&
          error.status !== 409 && error.status !== 429) {
        sessionStorage.removeItem(DRAFT_KEY);
      }
      announce(error?.message || "We couldn't save your gift details just now. Please try again or contact Rewario Support.", "error");
      if (submit) submit.disabled = false;
    }
  });
}


bindMessageStudio({
  messageInput: document.querySelector("#sender_message"),
  occasion: document.querySelector("#message-occasion"),
  tone: document.querySelector("#message-tone"),
  relationship: document.querySelector("#message-relationship"),
  length: document.querySelector("#message-length"),
  notes: document.querySelector("#message-notes"),
  status: document.querySelector("#message-studio-status"),
  generate: document.querySelector("#message-studio-generate"),
  refine: document.querySelector("#message-studio-refine")
});

try {
  const user = await getVerifiedUser();
  if (!user) {
    globalThis.location.replace("/auth/login.html");
  } else {
    watchForSignOut(getSupabaseClient(), () => globalThis.location.replace("/auth/login.html"));
    const saved = readPending();
    if (saved) showPending(saved);
    else {
      if (formPanel) formPanel.hidden = false;
    }
  }
} catch (error) {
  // Keep the page content visible if authentication or a network dependency
  // fails. The user gets an actionable message instead of an empty page.
  announce("We couldn't verify your sign-in. Please sign in again, then return to create your gift.", "error");
}
