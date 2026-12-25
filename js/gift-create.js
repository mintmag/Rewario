import { getVerifiedUser } from "./auth.js";
import { getSupabaseClient } from "./supabase.js";
import { watchForSignOut } from "./session-guard.js";
import { EdgeFunctionError } from "./services/edge-functions.js";
import { createGiftDraft, newGiftDraftIdempotencyKey, listDigitalEnvelopeCatalogue } from "./services/gift.service.js";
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
const envelopeOptionsRoot = document.querySelector("#gift-envelope-options");
const envelopeStatus = document.querySelector("#gift-envelope-status");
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

function renderEnvelopeOptions(designs = []) {
  if (!envelopeOptionsRoot) return;
  envelopeOptionsRoot.replaceChildren();
  const signature = document.createElement("label");
  signature.className = "gift-envelope-option is-selected";
  const defaultRadio = document.createElement("input");
  defaultRadio.type = "radio";
  defaultRadio.name = "envelopeDesignId";
  defaultRadio.value = "";
  defaultRadio.checked = true;
  const defaultPreview = document.createElement("div");
  defaultPreview.className = "gift-envelope-option__preview gift-envelope-option__preview--signature";
  defaultPreview.textContent = "R";
  const defaultDetails = document.createElement("span");
  defaultDetails.className = "gift-envelope-option__details";
  const defaultName = document.createElement("strong");
  defaultName.textContent = "Rewario Signature";
  const defaultCopy = document.createElement("small");
  defaultCopy.textContent = "The signature Rewario envelope";
  defaultDetails.append(defaultName, defaultCopy);
  signature.append(defaultRadio, defaultPreview, defaultDetails);
  envelopeOptionsRoot.append(signature);
  defaultRadio.addEventListener("change", () => {
    envelopeOptionsRoot.querySelectorAll(".gift-envelope-option").forEach(item => item.classList.toggle("is-selected", item === signature));
    if (envelopeStatus) envelopeStatus.textContent = "Rewario Signature envelope selected.";
  });
  for (const design of designs) {
    if (!design || typeof design.id !== "string" || typeof design.name !== "string") continue;
    const label = document.createElement("label");
    label.className = "gift-envelope-option";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "envelopeDesignId";
    radio.value = design.id;
    const preview = document.createElement("div");
    preview.className = "gift-envelope-option__preview";
    const asset = Array.isArray(design.assets)
      ? design.assets.find(item => item.role === "envelope_preview") || design.assets.find(item => item.role === "envelope_exterior")
      : null;
    if (asset && typeof asset.url === "string") {
      const image = document.createElement("img");
      image.src = asset.url;
      image.alt = design.name + " envelope preview";
      image.loading = "lazy";
      image.decoding = "async";
      preview.append(image);
    } else preview.textContent = "REWARIO";
    const details = document.createElement("span");
    details.className = "gift-envelope-option__details";
    const name = document.createElement("strong");
    name.textContent = design.name;
    const description = document.createElement("small");
    description.textContent = design.description || "A considered envelope design for your gift.";
    details.append(name, description);
    if (design.featured === true) {
      const featured = document.createElement("em");
      featured.textContent = "Featured";
      details.append(featured);
    }
    label.append(radio, preview, details);
    radio.addEventListener("change", () => {
      envelopeOptionsRoot.querySelectorAll(".gift-envelope-option").forEach(item => item.classList.toggle("is-selected", item === label));
      if (envelopeStatus) envelopeStatus.textContent = design.name + " envelope selected.";
    });
    envelopeOptionsRoot.append(label);
  }
  if (envelopeStatus) envelopeStatus.textContent = designs.length
    ? "Choose a design or keep Rewario Signature."
    : "The signature envelope is available. More designs will appear as they are approved.";
}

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
  const contacts = ["recipient_email", "recipient_whatsapp_phone", "recipient_sms_phone"]
    .some((key) => String(data.get(key) || "").trim());
  const consent = data.get("recipient_notification_consent") === "on";
  if (!contacts) throw new Error("Add at least one recipient delivery destination: email, WhatsApp or SMS.");
  if (consent && !contacts) throw new Error("Add at least one recipient contact channel before confirming notification consent.");

  const payload = {
    amount,
    ...(message ? { sender_message: message } : {}),
    sender_display_mode: mode,
    recipient_notification_consent: consent,
    ...optional(data, "recipient_name"),
    ...optional(data, "recipient_email"),
    ...optional(data, "recipient_whatsapp_phone"),
    ...optional(data, "recipient_sms_phone"),
  };
  const envelopeDesignId = String(data.get("envelopeDesignId") || "").trim();
  if (envelopeDesignId) payload.envelope_design_id = envelopeDesignId;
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
      try {
        const designs = await listDigitalEnvelopeCatalogue();
        renderEnvelopeOptions(designs);
      } catch {
        renderEnvelopeOptions([]);
        if (envelopeStatus) envelopeStatus.textContent = "The additional envelope designs could not be loaded. You can continue with Rewario Signature.";
      }
      if (formPanel) formPanel.hidden = false;
    }
  }
} catch (error) {
  // Keep the page content visible if authentication or a network dependency
  // fails. The user gets an actionable message instead of an empty page.
  announce("We couldn't verify your sign-in. Please sign in again, then return to create your gift.", "error");
}
