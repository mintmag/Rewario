import { getSupabaseClient } from "/js/supabase.js";

const status = document.querySelector("#thankyou-status");
const compose = document.querySelector("#thankyou-compose");
const closed = document.querySelector("#thankyou-closed");
const form = document.querySelector("#thankyou-form");
const message = document.querySelector("#thankyou-message");
const count = document.querySelector("#thankyou-count");
const submit = document.querySelector("#thankyou-submit");
const expiry = document.querySelector("#thankyou-expiry");
const params = new URLSearchParams(window.location.search);
const reference = (params.get("ref") || "").trim().toUpperCase();
const token = (params.get("token") || "").trim();

function showStatus(text, kind = "info") {
  status.textContent = text;
  status.dataset.kind = kind;
  status.hidden = false;
}
function hideSensitiveUrl() {
  try {
    const clean = new URL(window.location.href);
    clean.search = "";
    window.history.replaceState({}, document.title, clean.pathname);
  } catch { /* Keep the page usable if browser history is unavailable. */ }
}
function formatExpiry(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Your seven-day response window is active.";
  return "You can send one response until " + date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) + ".";
}
async function invoke(action, extra = {}) {
  const client = getSupabaseClient();
  const { data, error } = await client.functions.invoke("surprise-thank-you", {
    body: { action, reference, token, ...extra },
  });
  if (error) throw error;
  if (!data?.success) throw new Error(data?.message || "This Thank You request could not be completed.");
  return data.data || {};
}

message?.addEventListener("input", () => { count.textContent = String(message.value.length); });

async function initialise() {
  if (!/^RWTH[A-F0-9]{16}$/.test(reference) || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
    showStatus("This card link is incomplete. Please use the full access link printed on your Rewario card.", "error");
    return;
  }
  try {
    const result = await invoke("open");
    hideSensitiveUrl();
    if (result.has_response) {
      closed.textContent = "Your Thank You has already been sent. Thank you for taking a moment to share your appreciation.";
      closed.hidden = false;
      return;
    }
    if (!result.response_expires_at || new Date(result.response_expires_at).getTime() <= Date.now()) {
      closed.textContent = "The seven-day Thank You response window has ended. Your delivered gift remains unaffected.";
      closed.hidden = false;
      return;
    }
    expiry.textContent = formatExpiry(result.response_expires_at);
    compose.hidden = false;
  } catch (error) {
    showStatus(error.message || "This Thank You link is not active. It becomes available after delivery has been verified.", "error");
  }
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const value = String(message.value || "").trim();
  if (!value || value.length > 500) {
    showStatus("Please write a message of up to 500 characters.", "error");
    return;
  }
  submit.disabled = true;
  submit.textContent = "Sending…";
  try {
    await invoke("submit", { message_text: value });
    compose.hidden = true;
    closed.textContent = "Your Thank You has been sent privately to the sender. We appreciate you taking the time to share it.";
    closed.hidden = false;
    showStatus("Your Thank You has been sent.", "success");
  } catch (error) {
    showStatus(error.message || "Your message could not be sent. Please try again.", "error");
    submit.disabled = false;
    submit.textContent = "Send my Thank You";
  }
});

initialise();
