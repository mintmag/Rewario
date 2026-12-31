import { getSupabaseClient } from "./supabase.js";

const requestForm = document.querySelector("#service-media-request-form");
const verifyForm = document.querySelector("#service-media-verify-form");
const referencePanel = document.querySelector("#service-media-reference-panel");
const verifyPanel = document.querySelector("#service-media-verify-panel");
const playerPanel = document.querySelector("#service-media-player-panel");
const status = document.querySelector("#service-media-status");
const playerStatus = document.querySelector("#service-media-player-status");
const playerList = document.querySelector("#service-media-player-list");
const refreshButton = document.querySelector("#service-media-refresh");
const resendButton = document.querySelector("#service-media-resend");

let challengeId = null;
let playbackToken = null;
let currentContext = null;

function announce(element, message, error = false) {
  if (!element) return;
  element.textContent = message;
  element.hidden = !message;
  element.dataset.kind = error ? "error" : "info";
}

async function invoke(name, body) {
  const { data, error } = await getSupabaseClient().functions.invoke(name, { body });
  if (error) {
    let message = error.message || "We could not complete that request.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Retain the SDK message. */ }
    }
    throw new Error(message);
  }
  if (!data?.success) throw new Error(data?.message || "We could not complete that request.");
  return data.data;
}

requestForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = requestForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announce(status, "Sending your verification code…");
  try {
    const form = new FormData(requestForm);
    currentContext = {
      context_type: String(form.get("context_type")),
      context_reference: String(form.get("context_reference")).trim(),
    };
    const result = await invoke("request-service-media-access", currentContext);
    challengeId = result.challenge_id;
    verifyPanel.hidden = false;
    referencePanel.hidden = true;
    announce(status, "A verification code has been sent to the phone number provided for this gift.");
    document.querySelector("#service-media-code")?.focus();
  } catch (error) {
    announce(status, error instanceof Error ? error.message : "The verification code could not be sent.", true);
  } finally {
    button.disabled = false;
  }
});

async function loadMedia() {
  if (!playbackToken) return;
  refreshButton.disabled = true;
  playerList.replaceChildren();
  announce(playerStatus, "Loading your messages…");
  try {
    const result = await invoke("recipient-service-media", { access_token: playbackToken });
    const items = Array.isArray(result.media) ? result.media : [];
    for (const item of items) {
      if (!item || !["audio", "video"].includes(item.media_type) ||
          typeof item.signed_url !== "string" || typeof item.mime_type !== "string") continue;
      const card = document.createElement("article");
      card.className = "service-media-player-item";
      const heading = document.createElement("h3");
      heading.textContent = item.media_type === "audio" ? "Voice message" : "Video message";
      const media = document.createElement(item.media_type === "audio" ? "audio" : "video");
      media.controls = true;
      media.preload = "metadata";
      media.src = item.signed_url;
      if (item.media_type === "video") media.playsInline = true;
      media.addEventListener("error", () => announce(playerStatus, "This message could not be played. Refresh and try again.", true));
      card.append(heading, media);
      playerList.append(card);
    }
    announce(playerStatus, playerList.children.length
      ? "Your messages are ready. Press play to listen or watch."
      : "There are no voice or video messages attached to this gift.");
  } catch (error) {
    announce(playerStatus, error instanceof Error ? error.message : "Your messages could not be loaded.", true);
  } finally {
    refreshButton.disabled = false;
  }
}

resendButton?.addEventListener("click", async () => {
  if (!currentContext) return;
  resendButton.disabled = true;
  announce(status, "Sending a new verification code…");
  try {
    const result = await invoke("request-service-media-access", currentContext);
    challengeId = result.challenge_id;
    const codeInput = document.querySelector("#service-media-code");
    if (codeInput) codeInput.value = "";
    announce(status, "A new verification code has been sent to the phone number provided for this gift.");
    codeInput?.focus();
  } catch (error) {
    announce(status, error instanceof Error ? error.message : "A new code could not be sent.", true);
  } finally {
    resendButton.disabled = false;
  }
});

verifyForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = verifyForm.querySelector('button[type="submit"]');
  button.disabled = true;
  announce(status, "Verifying your code…");
  try {
    const form = new FormData(verifyForm);
    const result = await invoke("verify-service-media-access", {
      challenge_id: challengeId,
      code: String(form.get("code")).trim(),
    });
    playbackToken = result.access_token;
    verifyPanel.hidden = true;
    playerPanel.hidden = false;
    announce(status, "Your gift has been verified.");
    await loadMedia();
  } catch (error) {
    announce(status, error instanceof Error ? error.message : "The code could not be verified.", true);
  } finally {
    button.disabled = false;
  }
});

refreshButton?.addEventListener("click", () => void loadMedia());

window.addEventListener("pagehide", () => {
  playbackToken = null;
  challengeId = null;
  playerList?.replaceChildren();
});
