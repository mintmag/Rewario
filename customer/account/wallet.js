import { getVerifiedUser } from "/js/auth.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";
import { getWalletServiceStatus, loadWalletOverview, listWalletTransactions } from "/js/services/wallet.service.js";

const status = document.querySelector("#wallet-status");
const balance = document.querySelector("#wallet-balance");
const accountState = document.querySelector("#wallet-account-state");
const transactionList = document.querySelector("#wallet-transactions");
const loadMoreButton = document.querySelector("#wallet-load-more");

const state = { offset: 0, hasMore: false, loading: false };

function notice(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}

function formatNaira(minorUnits) {
  const amount = BigInt(minorUnits);
  const naira = amount / 100n;
  const kobo = String(amount % 100n).padStart(2, "0");
  return "₦" + new Intl.NumberFormat("en-NG", { maximumFractionDigits: 0 }).format(naira) + "." + kobo;
}

function formatDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function transactionLabel(entry) {
  const labels = {
    top_up: "Credit top-up",
    gift_credit: "Gift credit",
    purchase: "Purchase",
    refund: "Refund",
    manual_adjustment: "Account adjustment",
    transfer_in: "Credit received",
    transfer_out: "Credit sent"
  };
  return labels[entry.entry_type] || "Credit activity";
}

function renderTransaction(entry) {
  const item = document.createElement("li");
  item.className = "wallet-transaction-item";

  const details = document.createElement("div");
  details.className = "wallet-transaction-details";

  const title = document.createElement("strong");
  title.textContent = transactionLabel(entry);

  const date = document.createElement("span");
  date.textContent = formatDate(entry.created_at);

  const amount = document.createElement("strong");
  amount.className = entry.direction === "credit" ? "wallet-amount-credit" : "wallet-amount-debit";
  amount.textContent = (entry.direction === "credit" ? "+" : "−") + formatNaira(entry.amount_minor);

  details.append(title, date);
  item.append(details, amount);
  return item;
}

async function loadHistory(reset = false) {
  if (state.loading) return;
  state.loading = true;
  loadMoreButton.disabled = true;
  if (reset) {
    state.offset = 0;
    state.hasMore = false;
    transactionList.replaceChildren();
    const loading = document.createElement("li");
    loading.textContent = "Loading your Rewario Credit activity…";
    transactionList.append(loading);
  }
  try {
    const result = await listWalletTransactions({ limit: 20, offset: state.offset });
    if (reset) transactionList.replaceChildren();
    if (result.transactions.length === 0 && state.offset === 0) {
      const empty = document.createElement("li");
      empty.textContent = "No Rewario Credit transactions yet.";
      transactionList.append(empty);
    } else {
      for (const entry of result.transactions) transactionList.append(renderTransaction(entry));
    }
    state.offset = result.pagination.next_offset ?? state.offset;
    state.hasMore = result.pagination.has_more;
    loadMoreButton.hidden = !state.hasMore;
    notice("Your Rewario Credit account and activity are up to date.");
  } catch {
    if (reset) {
      transactionList.replaceChildren();
      const failed = document.createElement("li");
      failed.textContent = "Your Rewario Credit activity could not be loaded. Please try again.";
      transactionList.append(failed);
    }
    notice("Your balance is available, but credit activity could not be loaded.", "error");
  } finally {
    state.loading = false;
    loadMoreButton.disabled = false;
  }
}

loadMoreButton.addEventListener("click", () => loadHistory(false));

try {
  const user = await getVerifiedUser();
  if (!user) {
    globalThis.location.replace("/auth/login.html");
  } else {
    watchForSignOut(getSupabaseClient(), () => globalThis.location.replace("/auth/login.html"));
    const readiness = getWalletServiceStatus();
    if (!readiness.overviewEnabled || !readiness.ledgerEnabled || readiness.directTableAccess !== false) {
      throw new Error("Wallet access configuration is invalid.");
    }
    const result = await loadWalletOverview();
    balance.textContent = formatNaira(result.account.available_balance_minor);
    accountState.textContent = result.account.status === "active"
      ? "Your Rewario Credit account is active."
      : "Your Rewario Credit account is " + result.account.status + ". Please contact support if you need help.";
    if (result.account.status !== "active") notice("Your balance is shown for reference. Some account actions may be restricted.", "info");
    await loadHistory(true);
  }
} catch {
  balance.textContent = "Unavailable";
  accountState.textContent = "Your Rewario Credit account could not be loaded.";
  notice("Please sign in again or try loading your Rewario Credit account later.", "error");
}
