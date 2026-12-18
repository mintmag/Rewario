import { getSupabaseClient } from "./supabase.js";

const revealForm = document.querySelector("#gift-reveal-form");
const revealFormPanel = document.querySelector("#gift-reveal-form-panel");
const giftPanel = document.querySelector("#gift-revealed-panel");
const revealStatus = document.querySelector("#gift-reveal-status");
const redemptionPanel = document.querySelector("#gift-redemption-panel");
const redemptionForm = document.querySelector("#gift-redemption-form");
const redemptionStatus = document.querySelector("#gift-redemption-status");
const retryOptionsButton = document.querySelector("#retry-redemption-options");
const orderPanel = document.querySelector("#gift-redemption-order-panel");
const orderForm = document.querySelector("#gift-redemption-order-form");
const orderStatus = document.querySelector("#gift-redemption-order-status");
const optionSelect = document.querySelector("#redemption_option");
const optionDescription = document.querySelector("#redemption-option-description");
const amountInput = document.querySelector("#redemption_amount");
const detailFields = document.querySelector("#redemption-detail-fields");

const REVEAL_SESSION_KEY = "rewario.recipient-reveal-session.v1";
const REDEMPTION_SESSION_KEY = "rewario.recipient-redemption-session.v1";
let currentGiftReference = null;
let currentCurrencyCode = "NGN";
let currentCurrencyExponent = 2;
let currentRemainingValueMinor = "0";
let redemptionAccessToken = null;
let activeRedemptionOptions = [];
let pendingOrderIdempotencyKey = null;

function announce(element, message, kind = "info") {
  if (!element) return;
  element.textContent = message;
  element.dataset.kind = kind;
  element.hidden = !message;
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

function parseMajorToMinor(value, exponent) {
  const text = String(value || "").trim();
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text);
  if (!match) throw new Error("Enter a valid amount.");
  const fraction = match[2] || "";
  if (fraction.length > exponent) throw new Error("Enter no more than " + exponent + " decimal places.");
  const factor = 10n ** BigInt(exponent);
  const minor = BigInt(match[1]) * factor + BigInt((fraction + "0".repeat(exponent)).slice(0, exponent) || "0");
  if (minor <= 0n) throw new Error("The redemption amount must be greater than zero.");
  return minor.toString();
}

async function invokeFunction(name, body) {
  const { data, error } = await getSupabaseClient().functions.invoke(name, { body });
  if (error) {
    let message = error.message || "The request could not be completed.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Keep the SDK error message. */ }
    }
    throw new Error(message);
  }
  if (!data?.success) throw new Error(data?.message || "The request could not be completed.");
  return data.data;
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

  currentGiftReference = gift.gift_reference;
  currentCurrencyCode = gift.currency_code;
  currentCurrencyExponent = gift.currency_exponent;
  currentRemainingValueMinor = gift.remaining_value_minor;
  revealFormPanel.hidden = true;
  giftPanel.hidden = false;

  const canRedeem = (gift.status === "opened" || gift.status === "partially_redeemed") &&
    BigInt(gift.remaining_value_minor) > 0n;
  redemptionPanel.hidden = !canRedeem;
  if (canRedeem) void restoreRedemptionSession();
}

function createField(labelText, id, inputType = "text") {
  const wrapper = document.createElement("div");
  wrapper.className = "redemption-detail-field";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = labelText;
  const input = document.createElement(inputType === "select" ? "select" : "input");
  input.id = id;
  input.name = id;
  if (inputType !== "select") {
    input.type = inputType;
    input.autocomplete = "off";
  }
  wrapper.append(label, input);
  return { wrapper, input };
}

function renderOptionFields(option) {
  detailFields.replaceChildren();
  const schema = option.details_schema && typeof option.details_schema === "object" ? option.details_schema : {};

  if (option.requires_phone) {
    const field = createField("Recipient phone number", "phone_number", "tel");
    field.input.placeholder = "+2348012345678";
    field.input.inputMode = "tel";
    field.input.required = true;
    detailFields.append(field.wrapper);
  }
  if (option.requires_network) {
    const field = createField("Mobile network", "network", "select");
    field.input.required = true;
    const networks = Array.isArray(schema.network_values) ? schema.network_values : ["mtn", "glo", "airtel", "9mobile"];
    for (const network of networks) {
      if (!["mtn", "glo", "airtel", "9mobile"].includes(network)) continue;
      const choice = document.createElement("option");
      choice.value = network;
      choice.textContent = network.toUpperCase();
      field.input.append(choice);
    }
    detailFields.append(field.wrapper);
  }
  if (option.requires_offer) {
    const field = createField("Offer reference", "offer_reference");
    field.input.placeholder = "Enter the offer reference";
    field.input.maxLength = 100;
    field.input.required = true;
    detailFields.append(field.wrapper);
  }
}

function renderOptions(options) {
  activeRedemptionOptions = Array.isArray(options) ? options : [];
  optionSelect.replaceChildren();

  for (const option of activeRedemptionOptions) {
    const choice = document.createElement("option");
    choice.value = option.option_code;
    choice.textContent = option.display_name;
    optionSelect.append(choice);
  }

  if (activeRedemptionOptions.length === 0) {
    orderPanel.hidden = true;
    announceRedemption(
      "Your redemption secret is verified, but no redemption options are currently enabled for this gift. Your gift value is safe; no amount has been reserved.",
      "info",
    );
    retryOptionsButton.hidden = false;
    retryOptionsButton.textContent = "Refresh redemption options";
    return;
  }

  redemptionForm.hidden = true;
  retryOptionsButton.hidden = true;
  orderPanel.hidden = false;
  const selected = activeRedemptionOptions[0];
  optionDescription.textContent = selected.description || "Choose an eligible redemption option.";
  amountInput.placeholder = "Amount in " + currentCurrencyCode;
  renderOptionFields(selected);
}

async function loadRedemptionOptions() {
  if (!redemptionAccessToken || !currentGiftReference) return;
  retryOptionsButton.hidden = true;
  announceRedemption("Loading enabled redemption options…");
  try {
    const result = await invokeFunction("list-gift-redemption-options", {
      gift_reference: currentGiftReference,
      access_token: redemptionAccessToken,
    });
    currentRemainingValueMinor = String(result.remaining_value_minor);
    currentCurrencyCode = result.currency_code || currentCurrencyCode;
    currentCurrencyExponent = Number(result.currency_exponent ?? currentCurrencyExponent);
    renderOptions(result.options);
  } catch (error) {
    announceRedemption(error instanceof Error ? error.message : "Redemption options could not be loaded.", "error");
    retryOptionsButton.hidden = false;
    if (/session|unavailable/i.test(error instanceof Error ? error.message : "")) {
      redemptionForm.hidden = false;
      orderPanel.hidden = true;
      retryOptionsButton.hidden = true;
      redemptionAccessToken = null;
      try { sessionStorage.removeItem(REDEMPTION_SESSION_KEY); } catch { /* Ignore unavailable storage. */ }
    }
  }
}

async function restoreRedemptionSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(REDEMPTION_SESSION_KEY) || "null");
    if (saved && saved.session_scope === "redemption" &&
        saved.gift_reference === currentGiftReference &&
        typeof saved.access_token === "string" &&
        Date.parse(saved.expires_at) > Date.now()) {
      redemptionAccessToken = saved.access_token;
      redemptionForm.hidden = true;
      retryOptionsButton.hidden = false;
      await loadRedemptionOptions();
      return;
    }
  } catch { /* A recipient can always enter the secret again. */ }
  redemptionForm.hidden = false;
  orderPanel.hidden = true;
  retryOptionsButton.hidden = true;
}

function announceOrder(message, kind = "info") {
  announce(orderStatus, message, kind);
}

revealForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = revealForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announce(revealStatus, "Verifying your gift securely…");
  try {
    const formData = new FormData(revealForm);
    const giftReference = String(formData.get("gift_reference") || "").trim().toUpperCase();
    const revealPin = String(formData.get("reveal_pin") || "").trim();
    if (!/^RW[A-Z0-9]{8,98}$/.test(giftReference)) throw new Error("Enter the gift reference printed on your Rewario gift.");
    if (!/^\d{8}$/.test(revealPin)) throw new Error("Your reveal PIN must contain exactly eight digits.");

    const result = await invokeFunction("reveal-gift", {
      gift_reference: giftReference,
      reveal_pin: revealPin,
    });
    try {
      sessionStorage.setItem(REVEAL_SESSION_KEY, JSON.stringify({
        access_token: result.access_token,
        session_scope: "reveal",
        expires_at: result.session_expires_at,
        gift_reference: giftReference,
      }));
    } catch { /* The reveal view can still be shown without tab-local session persistence. */ }
    renderGift(result);
    revealForm.reset();
  } catch (error) {
    announce(revealStatus, error instanceof Error ? error.message : "The gift could not be revealed.", "error");
    button.disabled = false;
  }
});

redemptionForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = redemptionForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announce(redemptionStatus, "Verifying your separate redemption secret…");
  try {
    const secret = String(new FormData(redemptionForm).get("redemption_secret") || "").trim().toUpperCase();
    if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$/.test(secret)) {
      throw new Error("Enter the 20-character redemption secret provided separately by the sender.");
    }
    const result = await invokeFunction("authorize-gift-redemption", {
      gift_reference: currentGiftReference,
      redemption_secret: secret,
    });
    if (!result.access_token || result.session_scope !== "redemption") {
      throw new Error("The redemption authorization could not be verified.");
    }
    redemptionAccessToken = result.access_token;
    try {
      sessionStorage.setItem(REDEMPTION_SESSION_KEY, JSON.stringify({
        access_token: result.access_token,
        session_scope: "redemption",
        expires_at: result.session_expires_at,
        gift_reference: currentGiftReference,
      }));
    } catch { /* The page can continue without tab-local session persistence. */ }
    redemptionForm.reset();
    redemptionForm.hidden = true;
    button.disabled = false;
    await loadRedemptionOptions();
  } catch (error) {
    announce(redemptionStatus, error instanceof Error ? error.message : "The redemption secret could not be verified.", "error");
    button.disabled = false;
  }
});

retryOptionsButton?.addEventListener("click", () => void loadRedemptionOptions());

optionSelect?.addEventListener("change", () => {
  const selected = activeRedemptionOptions.find((option) => option.option_code === optionSelect.value);
  if (!selected) return;
  optionDescription.textContent = selected.description || "Choose an eligible redemption option.";
  renderOptionFields(selected);
});

orderForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = orderForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announceOrder("Reserving the selected gift value…");
  try {
    const option = activeRedemptionOptions.find((item) => item.option_code === optionSelect.value);
    if (!option) throw new Error("Choose an available redemption option.");
    const amountMinor = parseMajorToMinor(amountInput.value, currentCurrencyExponent);
    const minimum = BigInt(String(option.minimum_amount_minor));
    const maximum = option.maximum_amount_minor == null ? null : BigInt(String(option.maximum_amount_minor));
    if (BigInt(amountMinor) < minimum) throw new Error("The amount is below the minimum for this option.");
    if (maximum !== null && BigInt(amountMinor) > maximum) throw new Error("The amount exceeds the maximum for this option.");
    if (BigInt(amountMinor) > BigInt(currentRemainingValueMinor)) throw new Error("The amount exceeds the available gift value.");

    const details = {};
    for (const name of ["phone_number", "network", "offer_reference"]) {
      const field = orderForm.elements.namedItem(name);
      if (field && String(field.value || "").trim()) details[name] = String(field.value).trim();
    }
    if (!pendingOrderIdempotencyKey) {
      pendingOrderIdempotencyKey = "rw-redemption-" + crypto.randomUUID();
    }
    const result = await invokeFunction("create-gift-redemption-order", {
      gift_reference: currentGiftReference,
      access_token: redemptionAccessToken,
      option_code: option.option_code,
      amount_minor: amountMinor,
      idempotency_key: pendingOrderIdempotencyKey,
      details,
    });
    currentRemainingValueMinor = String(result.available_value_minor);
    document.querySelector("#revealed-remaining").textContent = formatMinor(
      currentRemainingValueMinor, currentCurrencyCode, currentCurrencyExponent,
    );
    const amountText = formatMinor(result.amount_minor, result.currency_code || currentCurrencyCode, currentCurrencyExponent);
    announceOrder(
      "Redemption request " + result.order_id + " is " + result.status +
      ". " + amountText + " is reserved. Available value: " +
      formatMinor(currentRemainingValueMinor, currentCurrencyCode, currentCurrencyExponent) +
      ". The ledger debit happens only after fulfilment is confirmed.",
      "success",
    );
    pendingOrderIdempotencyKey = null;
    amountInput.value = "";
    renderOptionFields(option);
    if (BigInt(currentRemainingValueMinor) <= 0n) {
      orderForm.querySelector('button[type="submit"]').disabled = true;
      announceOrder("No unreserved gift value remains. Your existing redemption request is awaiting fulfilment.", "success");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "The redemption request could not be reserved.";
    if (/redemption authorization has expired/i.test(message)) {
      redemptionAccessToken = null;
      redemptionForm.hidden = false;
      orderPanel.hidden = true;
      retryOptionsButton.hidden = true;
      try { sessionStorage.removeItem(REDEMPTION_SESSION_KEY); } catch { /* Ignore unavailable storage. */ }
      announceRedemption("Your redemption session expired. Enter the separate redemption secret again.", "error");
    }
    if (/request identifier was already used/i.test(message)) pendingOrderIdempotencyKey = null;
    announceOrder(message, "error");
  } finally {
    if (BigInt(currentRemainingValueMinor) > 0n) button.disabled = false;
  }
});
