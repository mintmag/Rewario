import { getVerifiedUser } from "./auth.js";
import { getSupabaseClient } from "./supabase.js";
import { watchForSignOut } from "./session-guard.js";
import { EdgeFunctionError } from "./services/edge-functions.js";
import { createGiftDraft, newGiftDraftIdempotencyKey } from "./services/gift.service.js";
import { createGiftPayment, newPaymentIdempotencyKey } from "./services/payment.service.js";
import { generateGiftMessage } from "./services/message-ai.service.js";

const form = document.querySelector("#gift-create-form");
const formPanel = document.querySelector("#gift-form-panel");
const pendingPanel = document.querySelector("#gift-pending-panel");
const status = document.querySelector("#gift-create-status");
const resumeButton = document.querySelector("#resume-payment");
const PENDING_KEY = "rewario.pending-gift-checkout.v1";
const DRAFT_KEY = "rewario.gift-draft-idempotency.v1";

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
        typeof value.paymentIdempotencyKey === "string" &&
        typeof value.paymentMethod === "string") return value;
  } catch { /* Ignore invalid tab-local state. */ }
  return null;
}
function writePending(value) {
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(value));
}
function showPending(value) {
  formPanel.hidden = true;
  pendingPanel.hidden = false;
  const reference = document.querySelector("#pending-gift-reference");
  const amount = document.querySelector("#pending-gift-amount");
  if (reference) reference.textContent = value.giftReference || "Created";
  if (amount) amount.textContent = "₦" + (value.amount || "");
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

async function continueToPayment() {
  const pending = readPending();
  if (!pending) {
    announce("No saved gift draft is waiting for payment.", "error");
    return;
  }
  if (resumeButton) resumeButton.disabled = true;
  announce("Preparing your secure Paystack checkout…");
  try {
    const payment = await createGiftPayment({
      giftId: pending.giftId,
      paymentMethod: pending.paymentMethod,
      provider: "paystack",
      idempotencyKey: pending.paymentIdempotencyKey,
    });
    pending.paymentTransactionId = payment.payment_transaction_id;
    pending.provider = payment.provider;
    writePending(pending);
    announce("Opening Paystack securely…", "success");
    globalThis.location.assign(payment.checkout_url);
  } catch (error) {
    announce(error instanceof Error ? error.message : "Checkout could not be prepared. Please retry.", "error");
    if (resumeButton) resumeButton.disabled = false;
  }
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
    announce("Creating your gift draft…");
    try {
      const payload = buildPayload();
      const key = sessionStorage.getItem(DRAFT_KEY) || newGiftDraftIdempotencyKey();
      sessionStorage.setItem(DRAFT_KEY, key);
      const gift = await createGiftDraft(payload, key);
      const pending = {
        giftId: gift.gift_id,
        giftReference: gift.gift_reference,
        amount: gift.amount,
        paymentMethod: String(new FormData(form).get("payment_method") || "card"),
        paymentIdempotencyKey: newPaymentIdempotencyKey(),
        createdAt: new Date().toISOString(),
      };
      writePending(pending);
      sessionStorage.removeItem(DRAFT_KEY);
      showPending(pending);
      await continueToPayment();
    } catch (error) {
      if (error instanceof EdgeFunctionError && error.status >= 400 && error.status < 500 &&
          error.status !== 409 && error.status !== 429) {
        sessionStorage.removeItem(DRAFT_KEY);
      }
      announce(error instanceof Error ? error.message : "Your gift draft could not be created.", "error");
      if (submit) submit.disabled = false;
    }
  });
}


const messageStudio = {
  occasion: document.querySelector("#message-occasion"),
  tone: document.querySelector("#message-tone"),
  relationship: document.querySelector("#message-relationship"),
  length: document.querySelector("#message-length"),
  notes: document.querySelector("#message-notes"),
  message: document.querySelector("#sender_message"),
  status: document.querySelector("#message-studio-status"),
  generate: document.querySelector("#message-studio-generate"),
  refine: document.querySelector("#message-studio-refine"),
};

function setMessageStudioStatus(message, kind = "info") {
  if (!messageStudio.status) return;
  messageStudio.status.textContent = message;
  messageStudio.status.dataset.kind = kind;
}

async function runMessageStudio(mode) {
  const button = mode === "refine" ? messageStudio.refine : messageStudio.generate;
  if (!button || !messageStudio.message) return;
  const draft = messageStudio.message.value.trim();
  if (mode === "refine" && !draft) {
    setMessageStudioStatus("Write a message first, then ask Rewario to refine it.", "error");
    return;
  }
  const payload = {
    mode,
    occasion: messageStudio.occasion?.value || "",
    tone: messageStudio.tone?.value || "heartfelt",
    relationship: messageStudio.relationship?.value.trim() || "",
    length: messageStudio.length?.value || "medium",
    key_points: messageStudio.notes?.value.trim() || "",
  };
  if (mode === "refine") payload.draft = draft;
  button.disabled = true;
  if (messageStudio.generate) messageStudio.generate.disabled = true;
  if (messageStudio.refine) messageStudio.refine.disabled = true;
  setMessageStudioStatus("Preparing a thoughtful draft…");
  try {
    const result = await generateGiftMessage(payload);
    messageStudio.message.value = result.message;
    messageStudio.message.dispatchEvent(new Event("input", { bubbles: true }));
    setMessageStudioStatus("Your draft is ready. Edit it until it sounds like you.", "success");
    messageStudio.message.focus();
  } catch (error) {
    setMessageStudioStatus(
      error instanceof Error ? error.message : "Message assistance is unavailable. You can still write your message yourself.",
      "error",
    );
  } finally {
    if (messageStudio.generate) messageStudio.generate.disabled = false;
    if (messageStudio.refine) messageStudio.refine.disabled = false;
  }
}

messageStudio.generate?.addEventListener("click", () => void runMessageStudio("generate"));
messageStudio.refine?.addEventListener("click", () => void runMessageStudio("refine"));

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
  announce(error instanceof Error ? error.message : "Sign in is required before creating a gift.", "error");
}
resumeButton?.addEventListener("click", () => void continueToPayment());
