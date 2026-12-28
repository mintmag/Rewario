import { getConciergeAdvice } from "./services/concierge.service.js";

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

  function render(advice) {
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
      render(advice);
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
