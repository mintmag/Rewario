import { getVerifiedUser } from "/js/auth.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";

const status = document.querySelector("#purchase-history-status");
const list = document.querySelector("#purchase-history-list");
const previous = document.querySelector("#purchase-history-previous");
const next = document.querySelector("#purchase-history-next");
const pageLabel = document.querySelector("#purchase-history-page");
let page = 1;
let hasMore = false;

const money = (minor) => new Intl.NumberFormat("en-NG", {
  style: "currency", currency: "NGN", maximumFractionDigits: 2,
}).format(Number(minor) / 100);

const label = (value) => ({
  succeeded: "Successful",
  processing: "Processing",
  reserved: "Awaiting confirmation",
  unknown: "Being checked",
  refunded: "Credit returned",
  failed: "Not completed",
}[value] || "Being checked");

function showStatus(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}

function renderPurchases(items) {
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "account-service-card purchase-history-empty";
    const heading = document.createElement("h2");
    heading.textContent = "No purchases yet";
    const copy = document.createElement("p");
    copy.textContent = "Your airtime and data purchases will appear here after your first transaction.";
    empty.append(heading, copy);
    list.append(empty);
    return;
  }

  for (const item of items) {
    const card = document.createElement("article");
    card.className = "purchase-history-item";
    const top = document.createElement("div");
    top.className = "purchase-history-item-top";
    const heading = document.createElement("h2");
    heading.textContent = item.service === "data" ? "Data bundle" : "Airtime top-up";
    const badge = document.createElement("span");
    badge.className = "purchase-status purchase-status-" + String(item.status).replace(/[^a-z]/g, "");
    badge.textContent = label(item.status);
    top.append(heading, badge);

    const detail = document.createElement("p");
    detail.className = "purchase-history-detail";
    detail.textContent = item.network.toUpperCase() + " · " + (item.recipient || "Mobile number");

    const bottom = document.createElement("div");
    bottom.className = "purchase-history-item-bottom";
    const amount = document.createElement("strong");
    amount.textContent = money(item.amount_minor);
    const date = document.createElement("time");
    date.dateTime = item.created_at;
    date.textContent = new Intl.DateTimeFormat("en-NG", {
      dateStyle: "medium", timeStyle: "short",
    }).format(new Date(item.created_at));
    bottom.append(amount, date);
    card.append(top, detail, bottom);
    if (["reserved", "processing", "unknown"].includes(item.status)) {
      const check = document.createElement("button");
      check.type = "button";
      check.className = "button button-secondary purchase-history-check";
      check.textContent = "Check status";
      check.addEventListener("click", async () => {
        check.disabled = true;
        check.textContent = "Checking…";
        try {
          const { data, error } = await getSupabaseClient().functions.invoke("vtu-requery", {
            body: { transaction_id: item.id },
          });
          if (error || !data?.success) throw error || new Error("Status check unavailable.");
          await loadPage(page);
        } catch {
          check.disabled = false;
          check.textContent = "Try again";
          showStatus("We are still checking this purchase. Please try again shortly.", "info");
        }
      });
      card.append(check);
    }
    list.append(card);
  }
}

async function loadPage(targetPage) {
  showStatus("Loading your purchases…");
  previous.disabled = true;
  next.disabled = true;
  try {
    const { data, error } = await getSupabaseClient().functions.invoke("vtu-history", {
      body: { page: targetPage },
    });
    if (error) throw error;
    if (!data?.success || !Array.isArray(data.data?.purchases)) {
      throw new Error("Purchase history is temporarily unavailable.");
    }
    page = data.data.page;
    hasMore = data.data.has_more === true;
    renderPurchases(data.data.purchases);
    pageLabel.textContent = "Page " + page;
    previous.disabled = page <= 1;
    next.disabled = !hasMore;
    showStatus(data.data.total
      ? "Showing your recent airtime and data purchases."
      : "Your purchase history is ready. New purchases will appear here.");
  } catch {
    showStatus("We could not load your purchase history. Please try again.", "error");
    previous.disabled = page <= 1;
  }
}

previous.addEventListener("click", () => { if (page > 1) loadPage(page - 1); });
next.addEventListener("click", () => { if (hasMore) loadPage(page + 1); });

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
