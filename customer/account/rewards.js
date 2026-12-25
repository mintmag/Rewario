import { getVerifiedUser } from "/js/auth.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";
import { getRewardsServiceStatus, loadRewardsOverview, listRewardsActivity, listRewardsCatalogue } from "/js/services/rewards.service.js";

const status = document.querySelector("#rewards-status");
const balance = document.querySelector("#rewards-balance");
const accountState = document.querySelector("#rewards-account-state");
const earned = document.querySelector("#rewards-earned");
const redeemed = document.querySelector("#rewards-redeemed");
const activityList = document.querySelector("#rewards-activity");
const loadMoreButton = document.querySelector("#rewards-load-more");
const catalogue = document.querySelector("#rewards-catalogue");
const catalogueStatus = document.querySelector("#rewards-catalogue-status");
const state = { offset: 0, hasMore: false, loading: false };

function notice(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}

function formatPoints(value) {
  return new Intl.NumberFormat("en-NG", { maximumFractionDigits: 0 }).format(BigInt(value));
}

function formatDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function activityLabel(entry) {
  const labels = {
    purchase_earning: "Purchase reward",
    gift_earning: "Gift reward",
    referral_reward: "Referral reward",
    campaign_bonus: "Campaign bonus",
    activity_reward: "Activity reward",
    redemption: "Points redeemed",
    manual_adjustment: "Account adjustment",
    reversal: "Reward reversal"
  };
  return labels[entry.entry_type] || "Rewards activity";
}

function renderCatalogueItem(item) {
  const card = document.createElement("article");
  card.className = "account-service-card";
  const title = document.createElement("h3");
  title.textContent = item.item_name;
  const description = document.createElement("p");
  description.textContent = item.description || "A Rewario Rewards catalogue item.";
  const cost = document.createElement("p");
  cost.textContent = formatPoints(item.points_cost) + " points";
  const checks = document.createElement("p");
  const eligibility = item.eligibility;
  const reasons = [];
  if (!eligibility.account_eligible) reasons.push("Rewards account is not active");
  if (!eligibility.catalogue_available) reasons.push(item.availability.replaceAll("_", " "));
  if (!eligibility.points_sufficient) reasons.push("Need " + formatPoints(eligibility.points_shortfall) + " more points");
  checks.textContent = reasons.length ? "Eligibility check: " + reasons.join(" · ") : "Basic eligibility checks passed";
  const note = document.createElement("p");
  note.textContent = "Redemption is not enabled yet. No points will be deducted.";
  card.append(title, description, cost, checks, note);
  return card;
}

async function loadCatalogue() {
  try {
    const result = await listRewardsCatalogue();
    catalogue.replaceChildren();
    if (result.items.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = "There are no published Rewards items at the moment.";
      catalogue.append(empty);
    } else {
      for (const item of result.items) catalogue.append(renderCatalogueItem(item));
    }
    catalogueStatus.textContent = "Showing published catalogue items. These checks do not reserve stock or authorise redemption.";
  } catch {
    catalogue.replaceChildren();
    const failed = document.createElement("p");
    failed.textContent = "The Rewards catalogue could not be loaded. Please try again later.";
    catalogue.append(failed);
    catalogueStatus.textContent = "Catalogue temporarily unavailable.";
    catalogueStatus.dataset.kind = "error";
  }
}

function renderEntry(entry) {
  const item = document.createElement("li");
  item.className = "wallet-transaction-item";
  const details = document.createElement("div");
  details.className = "wallet-transaction-details";
  const title = document.createElement("strong");
  title.textContent = activityLabel(entry);
  const date = document.createElement("span");
  date.textContent = formatDate(entry.created_at);
  const points = document.createElement("strong");
  points.className = entry.direction === "credit" ? "wallet-amount-credit" : "wallet-amount-debit";
  points.textContent = (entry.direction === "credit" ? "+" : "−") + formatPoints(entry.points) + " points";
  details.append(title, date);
  item.append(details, points);
  return item;
}

async function loadActivity(reset = false) {
  if (state.loading) return;
  state.loading = true;
  loadMoreButton.disabled = true;
  if (reset) {
    state.offset = 0;
    state.hasMore = false;
    activityList.replaceChildren();
    const loading = document.createElement("li");
    loading.textContent = "Loading your rewards activity…";
    activityList.append(loading);
  }
  try {
    const result = await listRewardsActivity({ limit: 20, offset: state.offset });
    if (reset) activityList.replaceChildren();
    if (result.activity.length === 0 && state.offset === 0) {
      const empty = document.createElement("li");
      empty.textContent = "No rewards activity yet. Eligible activity will appear here.";
      activityList.append(empty);
    } else {
      for (const entry of result.activity) activityList.append(renderEntry(entry));
    }
    state.offset = result.pagination.next_offset ?? state.offset;
    state.hasMore = result.pagination.has_more;
    loadMoreButton.hidden = !state.hasMore;
    notice("Your Rewario Rewards balance and activity are up to date.");
  } catch {
    if (reset) {
      activityList.replaceChildren();
      const failed = document.createElement("li");
      failed.textContent = "Your rewards activity could not be loaded. Please try again.";
      activityList.append(failed);
    }
    notice("Your points balance is available, but activity could not be loaded.", "error");
  } finally {
    state.loading = false;
    loadMoreButton.disabled = false;
  }
}

loadMoreButton.addEventListener("click", () => loadActivity(false));

try {
  const user = await getVerifiedUser();
  if (!user) {
    globalThis.location.replace("/auth/login.html");
  } else {
    watchForSignOut(getSupabaseClient(), () => globalThis.location.replace("/auth/login.html"));
    const readiness = getRewardsServiceStatus();
    if (!readiness.overviewEnabled || !readiness.historyEnabled ||
        readiness.redemptionEnabled !== false || readiness.automaticPointDecay !== false) {
      throw new Error("Rewards access configuration is invalid.");
    }
    const result = await loadRewardsOverview();
    balance.textContent = formatPoints(result.account.points_balance) + " points";
    earned.textContent = formatPoints(result.account.lifetime_points_earned);
    redeemed.textContent = formatPoints(result.account.lifetime_points_redeemed);
    accountState.textContent = result.account.account_status === "not_started"
      ? "Your points account will be ready when you earn your first eligible reward."
      : "Your rewards account is " + result.account.account_status + ".";
    await Promise.all([loadActivity(true), loadCatalogue()]);
  }
} catch {
  balance.textContent = "Unavailable";
  accountState.textContent = "Your Rewario Rewards account could not be loaded.";
  notice("Please sign in again or try loading your rewards later.", "error");
}
