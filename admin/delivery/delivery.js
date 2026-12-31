import { getSupabaseClient } from "/js/supabase.js";
import { getVerifiedUser, signOut } from "/js/auth.js";
import { watchForSignOut } from "/js/session-guard.js";
import { getRuntimeConfig } from "/js/config.js";
import { getPublicErrorMessage } from "/js/error-handler.js";

const $ = (selector) => document.querySelector(selector);
const status = $("#delivery-status"), identity = $("#delivery-identity");
const list = $("#delivery-list"), count = $("#delivery-count"), pageLabel = $("#delivery-page");
const filter = $("#delivery-filter"), refresh = $("#delivery-refresh");
const previous = $("#delivery-prev"), next = $("#delivery-next"), logout = $("#delivery-sign-out");
const PAGE_SIZE = 25;
let offset = 0, total = 0, busy = false, stopWatching;

function announce(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}
function node(tag, cls, value) {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (value !== undefined && value !== null) element.textContent = String(value);
  return element;
}
function date(value) {
  if (!value) return "Not scheduled";
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime())
    ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(parsed)
    : "Date unavailable";
}
function label(value) { return String(value || "unknown").replaceAll("_", " "); }
function render(rows) {
  list.replaceChildren();
  if (!rows.length) {
    list.append(node("p", "admin-empty", "No fulfilments match this status."));
    return;
  }
  for (const item of rows) {
    const card = node("article", "delivery-card");
    const header = node("div", "delivery-card-header");
    const title = node("div");
    title.append(node("h3", "", item.fulfilment_reference), node("p", "", item.order?.order_reference || "Order reference unavailable"));
    const pill = node("span", "delivery-status-pill", label(item.fulfilment_status));
    header.append(title, pill);
    card.append(header);
    const details = node("div", "delivery-details");
    for (const [name, value] of [
      ["Order type", label(item.order?.order_type)],
      ["Payment", label(item.order?.payment_status)],
      ["Sourcing", label(item.sourcing_method)],
      ["Scheduled dispatch", date(item.scheduled_dispatch_at)],
      ["Expected delivery", date(item.scheduled_delivery_at)],
      ["Dispatched", date(item.dispatched_at)],
      ["Delivered", date(item.delivered_at)],
    ]) {
      const cell = node("div");
      cell.append(node("span", "", name), node("strong", "", value));
      details.append(cell);
    }
    card.append(details);
    const parcels = node("section", "delivery-parcels");
    parcels.append(node("h4", "", "Parcels"));
    if (!item.parcels?.length) parcels.append(node("p", "delivery-muted", "No parcel has been created yet."));
    else for (const parcel of item.parcels) {
      const row = node("div", "delivery-parcel");
      const main = node("div");
      main.append(node("strong", "", parcel.parcel_reference), node("span", "", label(parcel.parcel_status)));
      const carrier = [parcel.carrier_name, parcel.carrier_service].filter(Boolean).join(" · ") || "Carrier not assigned";
      const tracking = parcel.carrier_tracking_reference ? "Tracking reference: " + parcel.carrier_tracking_reference : "Tracking reference not yet available";
      row.append(main, node("p", "", carrier + " · " + tracking), node("small", "", "Estimated delivery: " + date(parcel.estimated_delivery_at)));
      parcels.append(row);
    }
    card.append(parcels);
    list.append(card);
  }
}
async function load() {
  if (busy) return;
  busy = true;
  refresh.disabled = previous.disabled = next.disabled = true;
  announce("Loading delivery operations…");
  try {
    const { data: sessionData, error: sessionError } = await getSupabaseClient().auth.getSession();
    const token = sessionData?.session?.access_token;
    if (sessionError || !token) throw new Error("Your secure session has expired. Please sign in again.");
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset), status: filter.value });
    const config = getRuntimeConfig();
    const response = await fetch(config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/admin-delivery-operations?" + params, {
      method: "GET",
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    const payload = await response.json();
    if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "Delivery operations could not be loaded.");
    const data = payload.data;
    if (!Array.isArray(data?.fulfilments) || !data?.page || !Number.isSafeInteger(data.page.total)) throw new Error("The delivery service returned an invalid response.");
    render(data.fulfilments);
    total = data.page.total;
    count.textContent = total.toLocaleString("en-NG") + " fulfilments";
    pageLabel.textContent = "Showing " + (total ? offset + 1 : 0) + "–" + (offset + data.fulfilments.length) + " of " + total;
    previous.disabled = offset === 0;
    next.disabled = !data.page.has_more;
    announce("Delivery operations refreshed.");
  } catch (error) {
    announce(getPublicErrorMessage(error, "Delivery operations could not be loaded."), "error");
    list.replaceChildren(node("p", "admin-empty", "The delivery queue is unavailable. Check your access and try again."));
  } finally {
    busy = false;
    refresh.disabled = false;
  }
}
try {
  const user = await getVerifiedUser();
  if (!user) globalThis.location.replace("/auth/login.html");
  else {
    identity.textContent = user.email || "Authorised administrator";
    stopWatching = watchForSignOut(getSupabaseClient(), () => {
      stopWatching?.();
      globalThis.location.replace("/auth/login.html");
    });
    await load();
  }
} catch (error) {
  announce(getPublicErrorMessage(error, "Sign in with an authorised delivery administrator account."), "error");
}
refresh.addEventListener("click", () => void load());
filter.addEventListener("change", () => { offset = 0; void load(); });
previous.addEventListener("click", () => { offset = Math.max(0, offset - PAGE_SIZE); void load(); });
next.addEventListener("click", () => { if (offset + PAGE_SIZE < total) { offset += PAGE_SIZE; void load(); } });
logout.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    const { error } = await signOut();
    if (error) throw error;
    globalThis.location.replace("/auth/login.html");
  } catch {
    announce("You could not be signed out. Please try again.", "error");
    logout.disabled = false;
  }
});
