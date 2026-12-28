import { generateGiftMessage } from "./services/message-ai.service.js";

/**
 * Shared AI Message Studio binder used by Gifts, Surprises and Corporate
 * gifting. Each host page supplies its own form controls and target message.
 */
export function bindMessageStudio({
  messageInput, occasion, tone, relationship, length, notes, status, generate, refine
} = {}) {
  if (!messageInput || !status) {
    if (status) status.textContent = "Message assistance is unavailable on this page. You can still continue with the rest of your gift.";
    // A missing optional enhancement must never prevent the entire gift page
    // from initialising.
    return Object.freeze({ destroy() {} });
  }

  let refinementInstructions = null;
  if (notes?.parentElement) {
    const wrapper = document.createElement("div");
    wrapper.className = "message-studio-refinement";
    const label = document.createElement("label");
    label.textContent = "How should Rewario refine your message? (optional)";
    const field = document.createElement("textarea");
    field.id = (notes.id || "message-studio") + "-refinement-instructions";
    field.rows = 2;
    field.maxLength = 500;
    field.placeholder = "For example: Make it more sincere but not too romantic, shorten it, and keep the wording natural.";
    label.htmlFor = field.id;
    wrapper.append(label, field);
    notes.insertAdjacentElement("afterend", wrapper);
    refinementInstructions = field;
  }

  function announce(message, kind = "info") {
    status.textContent = message;
    status.dataset.kind = kind;
  }

  async function run(mode) {
    const draft = String(messageInput.value || "").trim();
    if (mode === "refine" && !draft) {
      announce("Write a message first, then ask Rewario to refine it.", "error");
      return;
    }
    const payload = {
      mode,
      occasion: occasion?.value || "",
      tone: tone?.value || "heartfelt",
      relationship: relationship?.value.trim() || "",
      length: length?.value || "medium",
      key_points: notes?.value.trim() || "",
      refinement_instructions: mode === "refine" ? refinementInstructions?.value.trim() || "" : ""
    };
    if (mode === "refine") payload.draft = draft;
    if (generate) generate.disabled = true;
    if (refine) refine.disabled = true;
    announce("Preparing a thoughtful draft…");
    try {
      const result = await generateGiftMessage(payload);
      messageInput.value = result.message;
      messageInput.dispatchEvent(new Event("input", { bubbles: true }));
      announce(
        result.note || "Your draft is ready. Edit it until it sounds like you.",
        result.engine === "rewario_internal" && result.note ? "info" : "success"
      );
      messageInput.focus();
    } catch (error) {
      announce(
        error?.message || "Message suggestions are unavailable right now. You can still write or edit your own message.",
        "error"
      );
    } finally {
      if (generate) generate.disabled = false;
      if (refine) refine.disabled = false;
    }
  }

  const onGenerate = () => void run("generate");
  const onRefine = () => void run("refine");
  generate?.addEventListener("click", onGenerate);
  refine?.addEventListener("click", onRefine);

  return Object.freeze({
    destroy() {
      generate?.removeEventListener("click", onGenerate);
      refine?.removeEventListener("click", onRefine);
    }
  });
}
