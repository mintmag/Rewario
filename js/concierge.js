import { getConciergeAdvice } from "./services/concierge.service.js";
import { buildConciergeCardBrief } from "./card-studio/concierge-handoff.js";

function addText(parent, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

export function bindRewarioConcierge(panel) {
  if (!panel || panel.dataset.bound === "true") return;
  panel.dataset.bound = "true";
  const mode = panel.dataset.conciergeMode;
  const prefix = mode === "physical_surprise" ? "surprise" : "gift";
  const button = panel.querySelector("[data-concierge-submit]");
  const status = panel.querySelector("[data-concierge-status]");
  const output = panel.querySelector("[data-concierge-output]");
  const priority = panel.querySelector("[data-concierge-priority]");
  const interests = panel.querySelector("[data-concierge-interests]");
  const requestText = panel.querySelector("[data-concierge-request]");
  const budget = panel.querySelector("[data-concierge-budget]");

  function announce(message, kind = "info") {
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function render(advice, context) {
    output.replaceChildren();
    const heading = addText(output, "h3", "concierge-result__title", advice.headline);
    heading.id = prefix + "-concierge-result-title";
    addText(output, "p", "concierge-result__summary", advice.summary);
    const list = document.createElement("div");
    list.className = "concierge-result__recommendations";
    for (const item of advice.recommendations) {
      const article = document.createElement("article");
      article.className = "concierge-result__item";
      addText(article, "h4", "", item.title);
      addText(article, "p", "", item.detail);
      addText(article, "p", "concierge-result__reason", item.reason);
      list.append(article);
    }
    output.append(list);
    if (advice.limitations.length) {
      const limits = document.createElement("div");
      limits.className = "concierge-result__limits";
      addText(limits, "h4", "", "Important to know");
      const ul = document.createElement("ul");
      advice.limitations.forEach(item => addText(ul, "li", "", item));
      limits.append(ul);
      output.append(limits);
    }
    addText(output, "p", "concierge-result__next", advice.nextStep);
    const foot = document.createElement("p");
    foot.className = "concierge-result__footnote";
    foot.textContent = "Advisory only. You remain in control; this does not reserve, order, pay for or send anything.";
    output.append(foot);

    const actions = document.createElement("div");
    actions.className = "concierge-result__actions";
    const messageNotes = document.querySelector(prefix === "gift" ? "#message-notes" : "#surprise-message-notes");
    if (messageNotes) {
      const messageButton = document.createElement("button");
      messageButton.type = "button";
      messageButton.className = "button button-secondary";
      messageButton.textContent = "Use these details in my message";
      messageButton.addEventListener("click", () => {
        const lines = [];
        if (context.occasion) lines.push("Occasion: " + context.occasion);
        if (context.relationship) lines.push("Recipient relationship: " + context.relationship);
        if (context.interests.length) lines.push("Recipient enjoys: " + context.interests.join(", "));
        if (context.requestText) lines.push("Sender's idea: " + context.requestText);
        const addition = lines.join("\n");
        const existing = messageNotes.value.trim();
        if (addition && !existing.includes(addition)) {
          messageNotes.value = existing ? existing + "\n" + addition : addition;
          messageNotes.dispatchEvent(new Event("input", { bubbles: true }));
        }
        messageNotes.focus();
        messageNotes.scrollIntoView({ behavior: "smooth", block: "center" });
        announce("Your gifting details have been added to Message Studio. You can edit them before creating your message.", "success");
      });
      actions.append(messageButton);
    }

    const brief = buildConciergeCardBrief(context);
    if (brief) {
      const cardLink = document.createElement("a");
      cardLink.className = "button button-secondary";
      cardLink.href = "/customer/card-studio/";
      cardLink.target = "_blank";
      cardLink.rel = "noopener";
      cardLink.textContent = "Create a matching card design";
      cardLink.addEventListener("click", () => {
        try {
          localStorage.setItem("rewario.card-studio.concierge.v1", JSON.stringify({
            version: 1, createdAt: Date.now(), instruction: brief,
          }));
        } catch {
          announce("Card Studio will open, but your guidance could not be transferred. You can still enter the design brief manually.", "info");
        }
      });
      actions.append(cardLink);
    }
    if (actions.childElementCount) output.append(actions);
    output.hidden = false;
    panel.setAttribute("aria-describedby", heading.id);
  }

  button?.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Thinking through the options…";
    output.hidden = true;
    announce("Checking your preferences against Rewario's current catalogue…");
    try {
      const occasionNode = document.querySelector(prefix === "gift" ? "#message-occasion" : "#surprise-message-occasion");
      const relationshipNode = document.querySelector(prefix === "gift" ? "#message-relationship" : "#surprise-message-relationship");
      const stateNode = document.querySelector("#surprise-state");
      const cityNode = document.querySelector("#surprise-city");
      const amountNode = prefix === "gift" ? document.querySelector("#amount") : budget;
      const amount = amountNode?.value?.trim() || "";
      const context = {
        occasion: occasionNode?.value || "",
        relationship: relationshipNode?.value || "",
        requestText: String(requestText?.value || "").trim(),
        interests: String(interests?.value || "").split(/[,;\n]/).map(value => value.trim()).filter(Boolean).slice(0, 8),
      };
      const advice = await getConciergeAdvice({
        mode,
        occasion: occasionNode?.value || "",
        relationship: relationshipNode?.value || "",
        budget_naira: amount,
        state: stateNode?.value || "",
        city: cityNode?.value || "",
        priority: priority?.value || "not_sure",
        request_text: String(requestText?.value || "").trim(),
        recipient_interests: String(interests?.value || "").split(/[,;\n]/).map(value => value.trim()).filter(Boolean).slice(0, 8),
      });
      render(advice, context);
      announce("Your guidance is ready. Review it before continuing.", "success");
    } catch (error) {
      announce(error?.message || "The Concierge is temporarily unavailable. Your form entries have not been changed.", "error");
    } finally {
      button.disabled = false;
      button.textContent = "Get my Rewario guidance";
    }
  });
}

document.querySelectorAll("[data-rewario-concierge]").forEach(bindRewarioConcierge);
