import { getVerifiedUser } from "./auth.js";
import { getSupabaseClient } from "./supabase.js";
import { watchForSignOut } from "./session-guard.js";
import { EdgeFunctionError } from "./services/edge-functions.js";
import { createGiftDraft, newGiftDraftIdempotencyKey, listDigitalGiftCardDesigns, listGiftRedemptionCatalogue, checkGiftRedemptionCoverage } from "./services/gift.service.js";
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

function optional(formData, key, payloadKey = key) {
  const value = String(formData.get(key) || "").trim();
  if (value) return { [payloadKey]: value };
  return {};
}

const designRoot = document.querySelector("#gift-card-designs");
const designStatus = document.querySelector("#gift-card-design-status");
const designCategory = document.querySelector("#gift-design-category");
const designSearch = document.querySelector("#gift-design-search");
const designIdInput = document.querySelector("#gift-card-design-id");
let cardDesigns = [];
let selectedCardDesignId = "";

function renderGiftCardDesigns() {
  if (!designRoot) return;
  const category = designCategory?.value || "";
  const query = (designSearch?.value || "").trim().toLowerCase();
  const visible = cardDesigns.filter(item => {
    const itemCategory = Array.isArray(item.category) ? item.category[0] : item.category;
    return (!category || itemCategory?.category_code === category) &&
      (!query || (item.design_name + " " + (item.design_description || "") + " " + (itemCategory?.category_name || "")).toLowerCase().includes(query));
  });
  designRoot.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "field-note";
    empty.textContent = "No card designs match those filters.";
    designRoot.append(empty);
    return;
  }
  for (const design of visible) {
    const theme = design.theme_config || {};
    const button = document.createElement("button");
    button.type = "button";
    button.className = "gift-card-design-option";
    button.setAttribute("aria-pressed", String(design.id === selectedCardDesignId));
    const swatch = document.createElement("span");
    swatch.className = "gift-card-design-swatch";
    swatch.style.setProperty("--card-base", theme.base || "#4b1025");
    swatch.style.setProperty("--card-accent", theme.accent || "#d4af68");
    swatch.style.setProperty("--card-canvas", theme.canvas || "#f7f0e5");
    swatch.dataset.style = String(theme.background_style || "minimal");
    swatch.dataset.ornament = String(design.decoration_config?.ornament || "minimal");
    const title = document.createElement("span");
    title.textContent = design.design_name;
    swatch.append(title);
    const name = document.createElement("strong");
    name.textContent = design.design_name;
    const categoryLabel = Array.isArray(design.category) ? design.category[0]?.category_name : design.category?.category_name;
    const meta = document.createElement("small");
    meta.textContent = [categoryLabel, design.is_premium ? "Premium collection" : "Signature collection"].filter(Boolean).join(" · ");
    button.append(swatch, name, meta);
    button.addEventListener("click", () => {
      selectedCardDesignId = design.id;
      designIdInput.value = design.id;
      renderGiftCardDesigns();
      if (designStatus) designStatus.textContent = design.design_name + " selected. Your Rewario Signature envelope remains unchanged.";
    });
    designRoot.append(button);
  }
}
async function initialiseGiftCardDesigns() {
  if (!designRoot) return;
  try {
    const catalogue = await listDigitalGiftCardDesigns();
    cardDesigns = catalogue.designs;
    if (designCategory) {
      for (const item of catalogue.categories) designCategory.add(new Option(item.category_name, item.category_code));
    }
    if (!cardDesigns.length) {
      designRoot.textContent = "The card collection is being prepared. Please try again later.";
      return;
    }
    const featured = cardDesigns.find(item => item.is_featured) || cardDesigns[0];
    selectedCardDesignId = featured.id;
    designIdInput.value = featured.id;
    renderGiftCardDesigns();
    if (designStatus) designStatus.textContent = cardDesigns.length + " published card designs are available. " + featured.design_name + " is selected.";
  } catch (error) {
    designRoot.textContent = error?.message || "The Rewario card collection could not be loaded.";
  }
}
designCategory?.addEventListener("change", renderGiftCardDesigns);
designSearch?.addEventListener("input", renderGiftCardDesigns);
void initialiseGiftCardDesigns();

const giftChoiceRadios = [...document.querySelectorAll('input[name="gift_choice_mode"]')];
const restrictedPanel = document.querySelector("#gift-restricted-selection");
const restrictedType = document.querySelector("#gift-restricted-type");
const restrictedItems = document.querySelector("#gift-restricted-items");
const restrictedId = document.querySelector("#gift-restricted-id");
const restrictedKind = document.querySelector("#gift-restricted-kind");
const restrictedStatus = document.querySelector("#gift-restricted-status");
const recipientCountry = document.querySelector("#recipient_country_code");
const recipientState = document.querySelector("#recipient_state");
const recipientCity = document.querySelector("#recipient_city");
const coverageButton = document.querySelector("#gift-check-redemption-coverage");
const coverageStatus = document.querySelector("#gift-redemption-coverage-status");
const locationAckWrap = document.querySelector("#gift-location-ack-wrap");
const locationAck = document.querySelector("#recipient_location_acknowledged");
const giftAmountInput = document.querySelector("#amount");
let redemptionCatalogue = null;

function selectedGiftChoiceMode() {
  return giftChoiceRadios.find(item => item.checked)?.value || "free_choice";
}
function formatMinorNaira(value) {
  return "₦" + (Number(value) / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function renderRestrictedChoices() {
  if (!restrictedItems) return;
  restrictedItems.replaceChildren();
  restrictedId.value = "";
  giftAmountInput.readOnly = false;
  if (restrictedStatus) restrictedStatus.textContent = "";
  restrictedKind.value = restrictedType.value;
  if (!redemptionCatalogue) {
    restrictedItems.textContent = "The digital redemption catalogue is not available yet.";
    return;
  }
  const kind = restrictedType.value;
  let items = [];
  if (kind === "merchant_product") items = redemptionCatalogue.merchant_items || [];
  else if (kind === "partner_service") items = redemptionCatalogue.partner_services || [];
  else items = redemptionCatalogue.value_services || [];
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "field-note";
    empty.textContent = kind === "merchant_product"
      ? "No participating merchant products are currently published for gift redemption."
      : kind === "partner_service"
        ? "No contracted partner experiences are currently available for gift redemption."
        : "No airtime, data or utility gift options are enabled yet. Standalone value-service purchasing is a separate journey.";
    restrictedItems.append(empty);
    return;
  }
  items.forEach(item => {
    const label = document.createElement("label");
    label.className = "gift-restricted-option";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "restricted_redemption_choice";
    radio.value = item.id;
    radio.required = true;
    const detail = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = item.name || item.display_name || item.offer_name || "Rewario value service";
    const meta = document.createElement("small");
    if (kind === "merchant_product") {
      meta.textContent = [item.variant_name, item.merchant_name, item.store_name, item.city_name, item.state_name, formatMinorNaira(item.price_minor)].filter(Boolean).join(" · ");
    } else if (kind === "partner_service") {
      meta.textContent = [item.partner_name, item.category, item.indicative_price_minor ? "From " + formatMinorNaira(item.indicative_price_minor) : "Quote required"].filter(Boolean).join(" · ");
    } else {
      meta.textContent = item.description || item.option_code;
    }
    detail.append(title, meta);
    if (item.description || item.short_description) {
      const description = document.createElement("small");
      description.textContent = item.description || item.short_description;
      detail.append(description);
    }
    label.append(radio, detail);
    radio.addEventListener("change", () => {
      restrictedId.value = item.id;
      restrictedKind.value = kind;
      if (kind === "merchant_product" && item.price_minor) {
        giftAmountInput.value = (Number(item.price_minor) / 100).toFixed(2);
        giftAmountInput.readOnly = true;
        restrictedStatus.textContent = "Selected at this merchant's current published retail price. The recipient may choose any eligible participating branch of this same merchant; another merchant cannot be substituted.";
      } else {
        giftAmountInput.readOnly = false;
        if (kind === "partner_service" && item.indicative_price_minor) {
          giftAmountInput.value = (Number(item.indicative_price_minor) / 100).toFixed(2);
          restrictedStatus.textContent = "Indicative partner value selected. Final service availability and price must be confirmed by the partner before fulfilment.";
        } else if (kind === "value_service") {
          restrictedStatus.textContent = "Selected value service. Enter the gift value above; applicable service rules will be shown before funding.";
        }
      }
      restrictedItems.querySelectorAll(".gift-restricted-option").forEach(node => node.classList.toggle("is-selected", node === label));
    });
    restrictedItems.append(label);
  });
}
async function loadGiftRedemptionCatalogue() {
  try {
    const state = recipientState?.value?.trim() || "";
    const city = recipientCity?.value?.trim() || "";
    if (!state || !city) {
      if (restrictedItems) restrictedItems.textContent = "Enter the recipient’s state and city first so we can check local coverage and show the network-wide redemption catalogue.";
      return;
    }
    redemptionCatalogue = await listGiftRedemptionCatalogue({countryCode:recipientCountry?.value||"NG",state,city});
    renderRestrictedChoices();
  } catch (error) {
    if (restrictedItems) restrictedItems.textContent = error?.message || "The digital redemption catalogue could not be loaded.";
  }
}
function syncGiftChoiceMode() {
  const restricted = selectedGiftChoiceMode() === "restricted";
  if (restrictedPanel) restrictedPanel.hidden = !restricted;
  if (!restricted) {
    restrictedId.value = "";
    restrictedKind.value = "";
    giftAmountInput.readOnly = false;
  } else {
    if (!redemptionCatalogue) void loadGiftRedemptionCatalogue();
    else renderRestrictedChoices();
  }
}
giftChoiceRadios.forEach(radio => radio.addEventListener("change", syncGiftChoiceMode));
restrictedType?.addEventListener("change", renderRestrictedChoices);
syncGiftChoiceMode();

async function runRecipientCoverageCheck() {
  if (!coverageButton || !coverageStatus) return;
  const location = {
    countryCode: recipientCountry?.value || "NG",
    state: recipientState?.value?.trim() || "",
    city: recipientCity?.value?.trim() || "",
  };
  if (!location.state || !location.city) {
    coverageStatus.textContent = "Enter the recipient’s state and city first.";
    return;
  }
  coverageButton.disabled = true;
  coverageStatus.textContent = "Checking active Rewario merchant locations and partner services…";
  try {
    const result = await checkGiftRedemptionCoverage(location);
    if (result.available) {
      if (locationAckWrap) locationAckWrap.hidden = true;
      if (locationAck) locationAck.checked = false;
      coverageStatus.textContent = "Coverage confirmed in " + result.city_name + ", " + result.state_name + ": " +
        result.eligible_merchant_locations + " eligible merchant location(s) and " +
        (result.eligible_partner_services || 0) + " partner service(s) are available. The recipient may also redeem through any other eligible Rewario merchant or partner location in the network.";
    } else {
      if (locationAckWrap) locationAckWrap.hidden = false;
      if (locationAck) locationAck.checked = false;
      coverageStatus.textContent = "No eligible Rewario merchant or partner service is currently available in " + result.city_name + ", " + result.state_name +
        ". The recipient can still redeem through another eligible merchant or partner service in the Rewario network. Acknowledgement is required to continue.";
    }
  } catch (error) {
    coverageStatus.textContent = error instanceof Error ? error.message :
      "No eligible Rewario merchant or partner redemption service is currently available in that location.";
  } finally {
    coverageButton.disabled = false;
  }
}
coverageButton?.addEventListener("click", runRecipientCoverageCheck);
[recipientState, recipientCity, recipientCountry].filter(Boolean).forEach(node => node.addEventListener("input", () => {
  if (coverageStatus) coverageStatus.textContent = "Recipient location changed. Check redemption availability again.";
  if (locationAckWrap) locationAckWrap.hidden = true;
  if (locationAck) locationAck.checked = false;
}));
[recipientState, recipientCity, recipientCountry].filter(Boolean).forEach(node => node.addEventListener("change", () => {
  if (restrictedPanel && !restrictedPanel.hidden) void loadGiftRedemptionCatalogue();
}));

function buildPayload() {
  const data = new FormData(form);
  const amount = String(data.get("amount") || "").trim();
  const message = String(data.get("sender_message") || "").trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    throw new Error("Enter a valid positive gift amount in naira, using up to two decimal places.");
  }
  const mode = String(data.get("sender_display_mode") || "named");
  const companyName = String(data.get("company_name") || "").trim();
  if (mode === "company" && !companyName) throw new Error("Enter the company name for company display mode.");
  const whatsapp = String(data.get("recipient_whatsapp_phone") || "").trim();
  const phone = String(data.get("recipient_sms_phone") || "").trim();
  const consent = data.get("recipient_notification_consent") === "on";
  if (!/^\+[1-9][0-9]{7,14}$/.test(phone)) throw new Error("Enter the recipient's required phone number in international format, e.g. +2348012345678.");
  if (!/^\+[1-9][0-9]{7,14}$/.test(whatsapp)) throw new Error("Enter the recipient's required WhatsApp number in international format, e.g. +2348012345678.");
  if (message.length < 2) throw new Error("Write a personal message for the recipient before continuing.");
  const designId = String(data.get("design_id") || "").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(designId)) {
    throw new Error("Choose a Rewario card design before continuing.");
  }

  const recipientStateValue = String(data.get("recipient_state") || "").trim();
  const recipientCityValue = String(data.get("recipient_city") || "").trim();
  if (recipientStateValue.length < 2 || recipientCityValue.length < 2) throw new Error("Enter the recipient’s state and city so Rewario can check merchant redemption coverage.");
  const choiceMode = selectedGiftChoiceMode();
  const payload = {
    amount,
    design_id: designId,
    gift_choice_mode: choiceMode,
    sender_message: message,
    sender_display_mode: mode,
    recipient_notification_consent: consent,
    recipient_country_code: String(data.get("recipient_country_code") || "NG"),
    recipient_state: String(data.get("recipient_state") || "").trim(),
    recipient_city: String(data.get("recipient_city") || "").trim(),
    recipient_location_acknowledged: locationAck?.checked === true,
    ...optional(data, "recipient_name"),
    ...optional(data, "recipient_email"),
    ...optional(data, "recipient_whatsapp_phone"),
    ...optional(data, "recipient_sms_phone"),
  };
  if (choiceMode === "restricted") {
    const restrictedIdValue = String(data.get("restricted_redemption_id") || "").trim();
    const restrictedKindValue = String(data.get("restricted_redemption_type") || "").trim();
    if (!restrictedIdValue || !["merchant_product","partner_service","value_service"].includes(restrictedKindValue)) {
      throw new Error("Choose an eligible merchant item, partner experience or value service for this restricted gift.");
    }
    payload.restricted_redemption_id = restrictedIdValue;
    payload.restricted_redemption_type = restrictedKindValue;
  }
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
      const coverage = await checkGiftRedemptionCoverage({countryCode:payload.recipient_country_code,state:payload.recipient_state,city:payload.recipient_city});
      if (!coverage.available && !payload.recipient_location_acknowledged) {
        if (locationAckWrap) locationAckWrap.hidden = false;
        throw new Error("There is no eligible merchant or partner service in the recipient’s city. Confirm that the recipient can redeem through another Rewario network location or service to continue.");
      }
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
