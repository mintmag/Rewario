import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

const $ = (selector) => document.querySelector(selector);
const statusBox = $("#admin-status");
const identity = $("#admin-identity");
const signOutButton = $("#admin-sign-out");
const rows = $("#gift-rows");
const countLabel = $("#gift-count");
const pageLabel = $("#gift-page-label");
const prevButton = $("#gift-prev");
const nextButton = $("#gift-next");
const refreshButton = $("#gift-refresh");
const statusFilter = $("#gift-status-filter");
const PAGE_SIZE = 25;
let supabase;
let offset = 0;
let total = 0;
let busy = false;

function announce(message, error = false) {
  statusBox.textContent = message;
  statusBox.dataset.kind = error ? "error" : "info";
  statusBox.hidden = !message;
}
function dateLabel(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(date)
    : "—";
}
function money(minor, currency, exponent) {
  if (!Number.isSafeInteger(minor) || minor < 0 || typeof currency !== "string" ||
      !Number.isInteger(exponent) || exponent < 0 || exponent > 4) return "Unavailable";
  try {
    return new Intl.NumberFormat("en-NG", { style: "currency", currency, minimumFractionDigits: exponent, maximumFractionDigits: exponent })
      .format(minor / (10 ** exponent));
  } catch { return currency + " " + (minor / (10 ** exponent)).toFixed(exponent); }
}
async function load() {
  if (busy) return;
  busy = true;
  refreshButton.disabled = true;
  prevButton.disabled = true;
  nextButton.disabled = true;
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset), status: statusFilter.value });
    const config = getRuntimeConfig();
    const response = await fetch(config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/admin-digital-gifts?" + params, {
      method: "GET", headers: { Authorization: "Bearer " + data.session.access_token, Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    const payload = await response.json();
    if (!response.ok || payload?.success !== true) {
      const error = new Error(payload?.message || "Digital Gifts could not be loaded.");
      error.status = response.status;
      throw error;
    }
    const page = payload.data?.page;
    const items = payload.data?.items;
    if (!page || !Array.isArray(items) || !Number.isSafeInteger(page.total) || page.total < 0) {
      throw new Error("The server returned an invalid Digital Gifts page.");
    }
    rows.replaceChildren();
    if (!items.length) {
      const tr = document.createElement("tr"), td = document.createElement("td");
      td.colSpan = 5; td.textContent = "No Digital Gifts match this filter."; tr.append(td); rows.append(tr);
    }
    for (const gift of items) {
      const tr = document.createElement("tr");
      const values = [
        gift.reference,
        gift.status,
        money(gift.original_value_minor, gift.currency_code, gift.currency_exponent),
        money(gift.remaining_value_minor, gift.currency_code, gift.currency_exponent),
        dateLabel(gift.created_at),
      ];
      values.forEach((value, index) => {
        const td = document.createElement("td");
        if (index === 1) { const badge = document.createElement("span"); badge.className = "gift-status"; badge.textContent = String(value ?? "unknown"); td.append(badge); }
        else td.textContent = String(value ?? "—");
        tr.append(td);
      });
      rows.append(tr);
    }
    total = page.total;
    countLabel.textContent = total.toLocaleString("en-NG") + " matching gifts";
    pageLabel.textContent = "Showing " + (total ? offset + 1 : 0) + "–" + (offset + items.length) + " of " + total;
    prevButton.disabled = offset === 0;
    nextButton.disabled = !page.has_more;
    announce("Digital Gifts queue refreshed.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "Digital Gifts could not be loaded.", true);
    if (error?.status === 401 || error?.status === 403) rows.replaceChildren();
  } finally {
    busy = false;
    refreshButton.disabled = false;
  }
}
async function start() {
  try {
    supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data?.user) { identity.textContent = "Not signed in"; announce("Sign in with an authorised administrator account.", true); return; }
    identity.textContent = data.user.email || "Authenticated administrator";
    signOutButton.hidden = false;
    await load();
  } catch (error) { announce(error instanceof Error ? error.message : "Administration could not start.", true); }
}
refreshButton.addEventListener("click", () => load());
statusFilter.addEventListener("change", () => { offset = 0; load(); });
prevButton.addEventListener("click", () => { offset = Math.max(0, offset - PAGE_SIZE); load(); });
nextButton.addEventListener("click", () => { if (offset + PAGE_SIZE < total) { offset += PAGE_SIZE; load(); } });
signOutButton.addEventListener("click", async () => {
  signOutButton.disabled = true;
  try { await signOut(); globalThis.location.assign("/auth/login.html"); }
  catch { announce("Sign out could not be confirmed. Close this tab after ending your session.", true); signOutButton.disabled = false; }
});
start();
