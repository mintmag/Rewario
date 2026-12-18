import { getSupabaseClient } from "./supabase.js";

const form = document.querySelector("#gift-reveal-form");
const formPanel = document.querySelector("#gift-reveal-form-panel");
const giftPanel = document.querySelector("#gift-revealed-panel");
const status = document.querySelector("#gift-reveal-status");
const SESSION_KEY = "rewario.recipient-reveal-session.v1";

function announce(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}

function formatMinor(value, currency = "NGN", exponent = 2) {
  let amount;
  try { amount = BigInt(String(value)); } catch { return "Value unavailable"; }
  if (amount < 0n || !Number.isInteger(exponent) || exponent < 0 || exponent > 4) return "Value unavailable";
  const divisor = 10n ** BigInt(exponent);
  const whole = amount / divisor;
  const fraction = exponent ? (amount % divisor).toString().padStart(exponent, "0") : "";
  const major = whole.toLocaleString("en-NG") + (fraction ? "." + fraction : "");
  return currency === "NGN" ? "₦" + major : currency + " " + major;
}

function renderGift(payload) {
  const gift = payload?.gift;
  if (!gift || typeof gift.sender_message !== "string" ||
      typeof gift.gift_reference !== "string" ||
      typeof gift.remaining_value_minor !== "string") {
    throw new Error("The revealed gift details could not be displayed.");
  }
  const sender = gift.sender_display_mode === "anonymous"
    ? "Someone thoughtful"
    : gift.sender_display_mode === "company"
      ? (gift.company_name || "A company")
      : (gift.sender_display_name || "Your sender");
  document.querySelector("#revealed-sender").textContent = sender;
  document.querySelector("#revealed-message").textContent = gift.sender_message;
  document.querySelector("#revealed-reference").textContent = gift.gift_reference;
  document.querySelector("#revealed-value").textContent = formatMinor(
    gift.original_value_minor, gift.currency_code, gift.currency_exponent,
  );
  document.querySelector("#revealed-remaining").textContent = formatMinor(
    gift.remaining_value_minor, gift.currency_code, gift.currency_exponent,
  );
  const recipient = document.querySelector("#revealed-recipient");
  recipient.textContent = gift.recipient_name ? "A gift for " + gift.recipient_name : "A gift prepared with care";
  const state = document.querySelector("#revealed-state");
  state.textContent = gift.status === "redeemed"
    ? "This gift has already been fully redeemed."
    : gift.status === "partially_redeemed"
      ? "Part of this gift has been used. The remaining value is shown above."
      : "Your gift has been revealed. The redemption secret is separate from this reveal PIN.";
  formPanel.hidden = true;
  giftPanel.hidden = false;
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  announce("Verifying your gift securely…");
  try {
    const formData = new FormData(form);
    const giftReference = String(formData.get("gift_reference") || "").trim().toUpperCase();
    const revealPin = String(formData.get("reveal_pin") || "").trim();
    if (!/^RW[A-Z0-9]{8,98}$/.test(giftReference)) throw new Error("Enter the gift reference printed on your Rewario gift.");
    if (!/^\d{8}$/.test(revealPin)) throw new Error("Your reveal PIN must contain exactly eight digits.");

    const { data, error } = await getSupabaseClient().functions.invoke("reveal-gift", {
      body: { gift_reference: giftReference, reveal_pin: revealPin },
    });
    if (error) {
      let message = error.message || "The gift could not be verified.";
      if (error.context instanceof Response) {
        try {
          const payload = await error.context.clone().json();
          if (typeof payload?.message === "string") message = payload.message;
        } catch { /* Keep the SDK error message. */ }
      }
      throw new Error(message);
    }
    if (!data?.success || !data.data?.access_token) {
      throw new Error(data?.message || "The gift reference or reveal PIN is invalid, or the gift is unavailable.");
    }
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({
        access_token: data.data.access_token,
        session_scope: "reveal",
        expires_at: data.data.session_expires_at,
        gift_reference: giftReference,
      }));
    } catch { /* The reveal view can still be shown without tab-local session persistence. */ }
    renderGift(data.data);
    form.reset();
  } catch (error) {
    announce(error instanceof Error ? error.message : "The gift could not be revealed.", "error");
    button.disabled = false;
  }
});
