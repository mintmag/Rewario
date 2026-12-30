import { askCustomerIntelligence } from "./services/intelligence.service.js";

function textNode(parent, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = String(text ?? "");
  parent.append(node);
  return node;
}

function formatDate(value) {
  if (typeof value !== "string") return "Date unavailable";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatMinor(value, currency, exponent = 2) {
  if (typeof value !== "string" || !/^\d{1,15}$/.test(value) ||
      typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) ||
      !Number.isInteger(exponent) || exponent < 0 || exponent > 6) return "Amount unavailable";
  const amount = Number(value) / (10 ** exponent);
  if (!Number.isFinite(amount) || !Number.isSafeInteger(Number(value))) return currency + " " + value + " minor units";
  try {
    return new Intl.NumberFormat("en-NG", {
      style: "currency",
      currency,
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    }).format(amount);
  } catch {
    return currency + " " + amount.toFixed(exponent);
  }
}

function renderAdvice(output, advice) {
  textNode(output, "h3", "customer-intelligence__result-title", advice.headline);
  textNode(output, "p", "customer-intelligence__summary", advice.summary);
  const recommendations = document.createElement("div");
  recommendations.className = "customer-intelligence__recommendations";
  for (const item of Array.isArray(advice.recommendations) ? advice.recommendations : []) {
    const article = document.createElement("article");
    article.className = "customer-intelligence__item";
    textNode(article, "h4", "", item.title);
    textNode(article, "p", "", item.detail);
    textNode(article, "p", "customer-intelligence__reason", item.reason);
    recommendations.append(article);
  }
  output.append(recommendations);
  if (Array.isArray(advice.limitations) && advice.limitations.length) {
    const limits = document.createElement("ul");
    limits.className = "customer-intelligence__limits";
    for (const item of advice.limitations) textNode(limits, "li", "", item);
    output.append(limits);
  }
  textNode(output, "p", "customer-intelligence__next", advice.nextStep);
}

function renderGiftRecords(output, result) {
  textNode(output, "p", "customer-intelligence__summary", result.summary);
  const list = document.createElement("div");
  list.className = "customer-intelligence__records";
  for (const gift of result.records) {
    const article = document.createElement("article");
    article.className = "customer-intelligence__record";
    textNode(article, "h4", "", gift.reference || "Gift reference unavailable");
    textNode(article, "p", "customer-intelligence__status", gift.status_explanation);
    textNode(article, "p", "", "Gift value: " + formatMinor(gift.original_value_minor, gift.currency, gift.currency_exponent));
    textNode(article, "p", "", "Remaining value: " + formatMinor(gift.remaining_value_minor, gift.currency, gift.currency_exponent));
    textNode(article, "p", "customer-intelligence__date", "Created " + formatDate(gift.created_at));
    list.append(article);
  }
  if (!result.records.length) textNode(list, "p", "", result.summary);
  output.append(list);
  if (result.hasMore) textNode(output, "p", "customer-intelligence__footnote", "There are older gifts in your history. Open Gifts you’ve sent below to browse them.");
}

function renderServiceRecords(output, result) {
  textNode(output, "p", "customer-intelligence__summary", result.summary);
  const list = document.createElement("div");
  list.className = "customer-intelligence__records";
  for (const purchase of result.records) {
    const article = document.createElement("article");
    article.className = "customer-intelligence__record";
    const title = [purchase.service, purchase.network].filter(Boolean).join(" · ");
    textNode(article, "h4", "", title || "Value-service transaction");
    textNode(article, "p", "customer-intelligence__status", "Status: " + (purchase.status || "Unavailable"));
    textNode(article, "p", "", "Amount: " + formatMinor(purchase.amount_minor, purchase.currency, 2));
    if (purchase.recipient) textNode(article, "p", "", "Recipient: " + purchase.recipient);
    textNode(article, "p", "customer-intelligence__date", "Created " + formatDate(purchase.created_at));
    if (purchase.completed_at) textNode(article, "p", "customer-intelligence__date", "Completed " + formatDate(purchase.completed_at));
    list.append(article);
  }
  if (!result.records.length) textNode(list, "p", "", result.summary);
  output.append(list);
  if (result.hasMore) textNode(output, "p", "customer-intelligence__footnote", "More transactions may be available in your purchase history.");
}

export function bindCustomerIntelligence(panel) {
  if (!panel || panel.dataset.bound === "true") return;
  panel.dataset.bound = "true";
  const form = panel.querySelector("[data-intelligence-form]");
  const input = panel.querySelector("[data-intelligence-request]");
  const button = panel.querySelector("[data-intelligence-submit]");
  const status = panel.querySelector("[data-intelligence-status]");
  const output = panel.querySelector("[data-intelligence-output]");

  form?.addEventListener("submit", async event => {
    event.preventDefault();
    if (button?.disabled) return;
    const requestText = String(input?.value || "").trim();
    if (!requestText || requestText.length > 500) {
      status.textContent = "Enter a request of up to 500 characters.";
      status.dataset.kind = "error";
      input?.focus();
      return;
    }
    button.disabled = true;
    button.textContent = "Rewario is checking…";
    output.replaceChildren();
    output.hidden = true;
    status.textContent = "Checking the appropriate Rewario service…";
    status.dataset.kind = "info";
    try {
      const result = await askCustomerIntelligence(requestText);
      const decision = result.decision;
      output.replaceChildren();
      if (decision.status !== "routed") {
        textNode(output, "p", "customer-intelligence__summary", decision.message);
      } else if (result.advice) {
        renderAdvice(output, result.advice);
      } else if (decision.task.key === "gift_status_explanation") {
        renderGiftRecords(output, result);
      } else if (decision.task.key === "service_status_explanation") {
        renderServiceRecords(output, result);
      } else if (result.integration === "not_connected") {
        textNode(output, "p", "customer-intelligence__summary", result.message);
      } else {
        textNode(output, "p", "customer-intelligence__summary", "The request was recognised, but no customer response is available yet.");
      }
      output.hidden = false;
      status.textContent = "Your response is ready.";
      status.dataset.kind = "success";
    } catch (error) {
      status.textContent = error?.message || "Rewario Intelligence is temporarily unavailable. Please try again.";
      status.dataset.kind = "error";
    } finally {
      button.disabled = false;
      button.textContent = "Ask Rewario";
    }
  });
}

document.querySelectorAll("[data-customer-intelligence]").forEach(bindCustomerIntelligence);
