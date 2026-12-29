import { getSupabaseClient } from "/js/supabase.js";

const status = document.querySelector("#sender-thankyou-status");
const content = document.querySelector("#sender-thankyou-content");
const message = document.querySelector("#sender-thankyou-message");
const media = document.querySelector("#sender-thankyou-media");
const audio = document.querySelector("#sender-thankyou-audio");
const video = document.querySelector("#sender-thankyou-video");
const videoTitle = document.querySelector("#sender-thankyou-video-title");
const date = document.querySelector("#sender-thankyou-date");
const orderId = new URLSearchParams(window.location.search).get("order") || "";

function showError(value) {
  status.textContent = value;
  status.dataset.kind = "error";
}
async function loadThankYou() {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) {
    showError("This notification link is invalid. Open the Thank You from your Rewario account.");
    return;
  }
  const client = getSupabaseClient();
  const { data: { session } } = await client.auth.getSession();
  if (!session) {
    const returnTo = "/customer/surprises/thank-you.html?order=" + encodeURIComponent(orderId);
    window.location.replace("/auth/login.html?returnTo=" + encodeURIComponent(returnTo));
    return;
  }
  const { data, error } = await client.functions.invoke("sender-surprise-thank-you", {
    body: { order_id: orderId },
  });
  if (error || !data?.success) {
    showError(data?.message || "This Thank You could not be opened. Sign in with the account that sent the Surprise.");
    return;
  }
  const result = data.data || {};
  if (result.message_text) {
    message.textContent = result.message_text;
    message.hidden = false;
  }
  if (result.voice_url) {
    audio.src = result.voice_url;
    audio.hidden = false;
    media.hidden = false;
  }
  if (result.video_url) {
    video.src = result.video_url;
    video.hidden = false;
    videoTitle.hidden = false;
    media.hidden = false;
  }
  date.textContent = result.submitted_at
    ? "Received " + new Date(result.submitted_at).toLocaleString()
    : "";
  content.hidden = false;
  status.hidden = true;
}
loadThankYou().catch(() => showError("Your Thank You could not be loaded. Please sign in again and retry."));
