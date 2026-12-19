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
    announce("This browser session has no pending Rewario payment to verify. Sign in and check your gifts dashboard.", "error");
    if (button) button.hidden = true;
    return;
  }
  if (button) button.disabled = true;
  announce("Checking the payment directly with the provider…");
  try {
    const result = await verifyGiftPayment(pending.paymentTransactionId);
    if (result?.gift_activation?.status === "activated") {
      const delivery = result.gift_activation.credential_delivery || "pending";
      sessionStorage.removeItem(PENDING_KEY);
      sessionStorage.removeItem("rewario.gift-draft-idempotency.v1");
      announce("Payment confirmed. Your gift is activated. Secure credential delivery to your verified sender email is " + delivery + ". Do not share your redemption secret in a notification or public message.", "success");
      if (button) button.hidden = true;
    } else {
      announce("Rewario has not confirmed successful payment yet. No gift value is released until the provider confirms it. You can check again shortly; do not create a second payment.", "info");
      if (button) button.disabled = false;
    }
  } catch (error) {
    announce(error instanceof Error ? error.message : "Payment verification could not be completed. Please try again.", "error");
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
