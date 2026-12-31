import { getVerifiedUser } from "/js/auth.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";

const status = document.querySelector("#purchase-history-status");
const list = document.querySelector("#purchase-history-list");
const previous = document.querySelector("#purchase-history-previous");
const next = document.querySelector("#purchase-history-next");
const refresh = document.querySelector("#purchase-history-refresh");
const pageLabel = document.querySelector("#purchase-history-page");
let page = 1;
let hasMore = false;
let loadSequence = 0;

const money = (minor) => new Intl.NumberFormat("en-NG", {
  style: "currency", currency: "NGN", maximumFractionDigits: 2,
}).format(Number(minor) / 100);

const STATUS_LABELS = Object.freeze({
  succeeded: "Successful",
  processing: "Processing",
  reserved: "Awaiting confirmation",
  unknown: "Being checked",
  refunded: "Credit returned",
  failed: "Not completed",
});
const STATUS_EXPLANATIONS = Object.freeze({
  succeeded: "Provider confirmation was recorded for this purchase.",
  processing: "The provider has not completed the request. Rewario is monitoring its outcome.",
  reserved: "The request is recorded and is awaiting provider confirmation.",
  unknown: "The outcome is not yet confirmed. Avoid making a duplicate purchase while this is checked.",
  refunded: "The purchase was not completed and the corresponding Rewario Credit was returned.",
  failed: "The purchase was not completed. Check the transaction details or contact support if you need help.",
});

function showStatus(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}
function safeDate(value) {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
function formatDate(value) {
  const date = safeDate(value);
  return date ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date) : "Date unavailable";
}
function makeText(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = value;
  return element;
}
function statusLabel(value) {
  return STATUS_LABELS[value] || "Being checked";
}
function renderPurchases(items) {
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "account-service-card purchase-history-empty";
    empty.append(
      makeText("h2", "", "No purchases yet"),
      makeText("p", "", "Your airtime and data purchases will appear here after your first transaction.")
    );
    list.append(empty);
    return;
  }

  for (const item of items) {
    const card = document.createElement("article");
    card.className = "purchase-history-item";
    const top = document.createElement("div");
    top.className = "purchase-history-item-top";
    const heading = makeText("h2", "", item.service === "data" ? "Data bundle" : "Airtime top-up");
    const badge = makeText("span", "purchase-status purchase-status-" + String(item.status).replace(/[^a-z]/g, ""), statusLabel(item.status));
    top.append(heading, badge);

    const detail = makeText("p", "purchase-history-detail",
      String(item.network || "Network").toUpperCase() + " · " + (item.recipient || "Mobile number"));
    const explanation = makeText("p", "purchase-history-state-copy",
      STATUS_EXPLANATIONS[item.status] || "The latest confirmed transaction state is being checked.");
    const bottom = document.createElement("div");
    bottom.className = "purchase-history-item-bottom";
    bottom.append(
      makeText("strong", "", money(item.amount_minor)),
      makeText("time", "", formatDate(item.created_at))
    );
    const reference = makeText("p", "purchase-history-reference", "Reference: " + String(item.id || "").slice(0, 8).toUpperCase());
    card.append(top, detail, explanation, bottom, reference);

    const completed = safeDate(item.completed_at);
    if (completed) card.append(makeText("p", "purchase-history-completed", "Outcome recorded: " + formatDate(item.completed_at)));

    if (["reserved", "processing", "unknown"].includes(item.status)) {
      const check = makeText("button", "button button-secondary purchase-history-check", "Check status");
      check.type = "button";
      check.addEventListener("click", async () => {
        check.disabled = true;
        check.textContent = "Checking…";
        try {
          const { data, error } = await getSupabaseClient().functions.invoke("vtu-requery", {
            body: { transaction_id: item.id },
          });
          if (error || !data?.success || !data.data?.status) throw error || new Error("Status check unavailable.");
          await loadPage(page);
        } catch {
          check.disabled = false;
          check.textContent = "Try again";
          showStatus("The latest outcome is not confirmed yet. Please try again shortly; avoid repeating the purchase.", "info");
        }
      });
      card.append(check);
    }
    list.append(card);
  }
}

async function loadPage(targetPage) {
  const request = ++loadSequence;
  showStatus("Loading your purchases…");
  previous.disabled = true;
  next.disabled = true;
  refresh.disabled = true;
  try {
    const { data, error } = await getSupabaseClient().functions.invoke("vtu-history", {
      body: { page: targetPage },
    });
    if (request !== loadSequence) return;
    if (error) throw error;
    if (!data?.success || !Array.isArray(data.data?.purchases) ||
        !Number.isInteger(data.data.page) || typeof data.data.has_more !== "boolean") {
      throw new Error("Purchase history is temporarily unavailable.");
    }
    page = data.data.page;
    hasMore = data.data.has_more;
    renderPurchases(data.data.purchases);
    pageLabel.textContent = "Page " + page;
    previous.disabled = page <= 1;
    next.disabled = !hasMore;
    showStatus(data.data.total
      ? "Showing your recent airtime and data purchases. Statuses reflect recorded provider outcomes."
      : "Your purchase history is ready. New purchases will appear here.");
  } catch {
    if (request !== loadSequence) return;
    showStatus("We could not load your purchase history. Please try again.", "error");
    previous.disabled = page <= 1;
  } finally {
    if (request === loadSequence) refresh.disabled = false;
  }
}

previous.addEventListener("click", () => { if (page > 1) void loadPage(page - 1); });
next.addEventListener("click", () => { if (hasMore) void loadPage(page + 1); });
refresh.addEventListener("click", () => void loadPage(page));

try {
  const user = await getVerifiedUser();
  if (!user) globalThis.location.replace("/auth/login.html");
  else {
    watchForSignOut(getSupabaseClient(), () => globalThis.location.replace("/auth/login.html"));
    await loadPage(1);
  }
} catch {
  showStatus("Please sign in to view your purchase history.", "error");
  globalThis.setTimeout(() => globalThis.location.replace("/auth/login.html"), 900);
}
