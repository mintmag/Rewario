import { generateGiftMessage } from "./services/message-ai.service.js";

/** One main message field with three selectable Rewario message ideas. */
export function bindMessageStudio({ messageInput, occasion, tone, relationship, length, status, generate } = {}) {
  if (!messageInput || !status) return Object.freeze({ destroy() {} });

  function announce(message, kind = "info") {
    status.textContent = message;
    status.dataset.kind = kind;
  }

  let optionsRoot = status.parentElement?.querySelector("[data-message-options]");
  if (!optionsRoot) {
    optionsRoot = document.createElement("div");
    optionsRoot.dataset.messageOptions = "";
    optionsRoot.className = "message-studio-options";
    optionsRoot.setAttribute("aria-live", "polite");
    status.insertAdjacentElement("afterend", optionsRoot);
  }

  async function brainstorm() {
    if (generate) generate.disabled = true;
    optionsRoot.replaceChildren();
    announce("Brainstorming distinct message ideas…");
    try {
      const result = await generateGiftMessage({
        mode: "generate",
        occasion: occasion?.value || "",
        tone: tone?.value || "heartfelt",
        relationship: relationship?.value.trim() || "",
        length: length?.value || "medium"
      });
      const messages = Array.isArray(result.messages) && result.messages.length ? result.messages : [result.message];
      const heading = document.createElement("strong");
      heading.textContent = "Choose the message that feels right";
      optionsRoot.append(heading);
      messages.forEach((message, index) => {
        const card = document.createElement("article");
        card.className = "message-studio-option";
        const label = document.createElement("span");
        label.textContent = "Option " + (index + 1);
        const preview = document.createElement("p");
        preview.textContent = message;
        const use = document.createElement("button");
        use.type = "button";
        use.className = "button button-secondary";
        use.textContent = "Use this version";
        use.addEventListener("click", () => {
          messageInput.value = message;
          messageInput.dispatchEvent(new Event("input", { bubbles: true }));
          messageInput.focus();
          optionsRoot.querySelectorAll(".message-studio-option").forEach((item) => item.classList.toggle("is-selected", item === card));
          announce("Selected. You can edit this in the main message area.", "success");
        });
        card.append(label, preview, use);
        optionsRoot.append(card);
      });
      messageInput.value = messages[0];
      messageInput.dispatchEvent(new Event("input", { bubbles: true }));
      announce(result.note || "Three distinct ideas are ready. Select one and edit it in the main message area.", "success");
    } catch (error) {
      announce(error?.message || "Message ideas are unavailable. You can still write your own message.", "error");
    } finally {
      if (generate) generate.disabled = false;
    }
  }

  const onGenerate = () => void brainstorm();
  generate?.addEventListener("click", onGenerate);
  return Object.freeze({ destroy() { generate?.removeEventListener("click", onGenerate); } });
}
