import { getVerifiedUser } from "./auth.js";
import { getSupabaseClient } from "./supabase.js";
import { watchForSignOut } from "./session-guard.js";
import { EdgeFunctionError } from "./services/edge-functions.js";
import { createGiftDraft, newGiftDraftIdempotencyKey } from "./services/gift.service.js";
import { bindMessageStudio } from "./message-studio.js";
import { getGiftMediaRecording, clearGiftMediaRecording } from "./media-studio.js";
import { uploadGiftMediaRecording } from "./services/media.service.js";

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
  if (!message) throw new Error("Write a personal message for the recipient.");
  const mode = String(data.get("sender_display_mode") || "named");
  const companyName = String(data.get("company_name") || "").trim();
  if (mode === "company" && !companyName) throw new Error("Enter the company name for company display mode.");
  const contacts = ["recipient_email", "recipient_whatsapp_phone", "recipient_sms_phone"]
    .some((key) => String(data.get(key) || "").trim());
  const consent = data.get("recipient_notification_consent") === "on";
  if (consent && !contacts) throw new Error("Add at least one recipient contact channel before confirming notification consent.");

  const payload = {
    amount,
    sender_message: message,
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
    else if (formPanel) formPanel.hidden = false;
  }
} catch (error) {
  if (formPanel) formPanel.hidden = true;
  announce("Please sign in before creating a gift.", "error");
}
