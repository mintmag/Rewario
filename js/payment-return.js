import { getVerifiedUser } from "./auth.js";
import { getSupabaseClient } from "./supabase.js";
import { watchForSignOut } from "./session-guard.js";
import { verifyGiftPayment } from "./services/payment.service.js";

const status = document.querySelector("#payment-return-status");
const button = document.querySelector("#verify-payment-again");
const PENDING_KEY = "rewario.pending-gift-checkout.v1";

function announce(message, kind = "info") {
  if (!status) return;
  status.textContent = message;
  status.dataset.kind = kind;
}
function readPending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(PENDING_KEY) || "null");
    if (value && typeof value.paymentTransactionId === "string" &&
        typeof value.giftId === "string") return value;
  } catch { /* Ignore malformed tab-local state. */ }
  return null;
}

async function verify() {
  const pending = readPending();
  if (!pending) {
    announce("We couldn't find a payment to check. Please sign in and review your gifts.", "error");
    if (button) button.hidden = true;
    return;
  }
  if (button) button.disabled = true;
  announce("Checking your payment…");
  try {
    const result = await verifyGiftPayment(pending.paymentTransactionId);
    if (result?.gift_activation?.status === "activated") {
      const delivery = result.gift_activation.credential_delivery === "sent" ? "have been sent" : "are being prepared";
      sessionStorage.removeItem(PENDING_KEY);
      sessionStorage.removeItem("rewario.gift-draft-idempotency.v1");
      announce("Payment confirmed. Your gift is activated. Your gift details " + delivery + " for your verified email address. Keep your redemption secret private.", "success");
      if (button) button.hidden = true;
    } else {
      announce("Your payment has not been confirmed yet, so your gift has not been activated. Please check again shortly. Do not make a second payment.", "info");
      if (button) button.disabled = false;
    }
  } catch (error) {
    announce("We couldn’t confirm your payment just now. Please try again shortly or contact Rewario Support.", "error");
    if (button) button.disabled = false;
  }
}

try {
  const user = await getVerifiedUser();
  if (!user) {
    globalThis.location.replace("/auth/login.html");
  } else {
    watchForSignOut(getSupabaseClient(), () => globalThis.location.replace("/auth/login.html"));
    if (button) button.disabled = false;
    button?.addEventListener("click", () => void verify());
    void verify();
  }
} catch (error) {
  announce(error instanceof Error ? error.message : "Sign in is required to verify this payment.", "error");
  if (button) button.hidden = true;
}
