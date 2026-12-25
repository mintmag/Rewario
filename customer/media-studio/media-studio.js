import { bindMessageStudio } from "/js/message-studio.js";

const message = document.querySelector("#studio-message");
const copyButton = document.querySelector("#studio-copy");
const status = document.querySelector("#studio-status");

bindMessageStudio({
  messageInput: message,
  occasion: document.querySelector("#studio-occasion"),
  tone: document.querySelector("#studio-tone"),
  relationship: document.querySelector("#studio-relationship"),
  length: document.querySelector("#studio-length"),
  notes: document.querySelector("#studio-notes"),
  status,
  generate: document.querySelector("#studio-generate"),
  refine: document.querySelector("#studio-refine")
});

copyButton.addEventListener("click", async () => {
  const value = String(message.value || "").trim();
  if (!value) {
    status.textContent = "Write or create a message before copying it.";
    status.dataset.kind = "error";
    return;
  }
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser.");
    await navigator.clipboard.writeText(value);
    status.textContent = "Message copied. You can paste it into a Rewario gift or card.";
    status.dataset.kind = "success";
  } catch {
    message.focus();
    message.select();
    status.textContent = "Select and copy the highlighted message, then paste it into your gift or card.";
    status.dataset.kind = "info";
  }
});
