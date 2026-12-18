import { verifyGiftPayment } from "./services/payment.service.js";

const status = document.querySelector("#payment-return-status");
const button = document.querySelector("#verify-payment-again");
const PENDING_KEY = "rewario.pending-gift-checkout.v1";

function announce(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}
function readPending() {
  try { return JSON.parse(sessionStorage.getItem(PENDING_KEY) || "null"); }
  catch { return null; }
}

async function verify() {
  const pending = readPending();
  if (!pending?.paymentTransactionId) {
    announce("This browser session has no pending Rewario payment to verify. Sign in and check your gifts dashboard.", "error");
    button.hidden = true;
    return;
  }
  button.disabled = true;
  announce("Checking the payment directly with the provider…");
  try {
    const result = await verifyGiftPayment(pending.paymentTransactionId);
    if (result?.gift_activation?.status === "activated") {
      const delivery = result.gift_activation.credential_delivery || "pending";
      sessionStorage.removeItem(PENDING_KEY);
      sessionStorage.removeItem("rewario.gift-draft-idempotency.v1");
      announce("Payment confirmed. Your gift is activated. Secure credential delivery to your verified sender email is " + delivery + ". Do not share your redemption secret in a notification or public message.", "success");
      button.hidden = true;
    } else {
      announce("Rewario has not confirmed successful payment yet. No gift value is released until the provider confirms it. You can check again shortly; do not create a second payment.", "info");
      button.disabled = false;
    }
  } catch (error) {
    announce(error instanceof Error ? error.message : "Payment verification could not be completed. Please try again.", "error");
    button.disabled = false;
  }
}
button?.addEventListener("click", () => void verify());
void verify();
