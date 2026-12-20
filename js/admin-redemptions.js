import { getRuntimeConfig } from "./config.js";
import { getSupabaseClient } from "./supabase.js";
import { getVerifiedUser, signOut } from "./auth.js";
import { formatMinor } from "./gift-redemption-contract.js";

const root = document.querySelector("#admin-redemptions-list");
const statusBox = document.querySelector("#admin-redemptions-status");
const filter = document.querySelector("#admin-redemption-status-filter");
const refresh = document.querySelector("#admin-redemptions-refresh");
const more = document.querySelector("#admin-redemptions-more");
const logout = document.querySelector("#admin-sign-out");
const PAGE_SIZE = 30;
let offset = 0;
let hasMore = false;
let loading = false;
let orders = [];
let config;
let supabase;

function node(tag, className, value) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (value !== undefined) item.textContent = value;
  return item;
}
function announce(message, error = false) {
  statusBox.textContent = message;
  statusBox.hidden = !message;
  statusBox.dataset.kind = error ? "error" : "info";
}
function date(value) {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime())
    ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(parsed)
    : "Date unavailable";
}
function statusLabel(value) {
  return String(value || "unknown").replaceAll("_", " ");
}
async function callApi(body) {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) throw new Error("Your administrator session has expired. Sign in again.");
  const response = await fetch(config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/admin-gift-redemption-orders", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + data.session.access_token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "omit",
  });
  let payload;
  try { payload = await response.json(); } catch { throw new Error("The administration service returned an unreadable response."); }
  if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "The requested operation could not be completed.");
  return payload.data;
}
function createActionForm(order, action) {
  const form = node("form", "admin-redemption-action");
  const label = node("label", "", action === "fulfill" ? "Confirmed provider / merchant reference" : "Reason for releasing the reservation");
  const input = node("input", "admin-redemption-action__input");
  input.required = true;
  input.maxLength = action === "fulfill" ? 200 : 500;
  input.autocomplete = "off";
  input.placeholder = action === "fulfill" ? "Enter the verified delivery reference" : "Explain why fulfilment did not complete";
  label.append(input);
  const submit = node("button", "admin-button " + (action === "fulfill" ? "admin-button--primary" : "admin-button--secondary"),
    action === "fulfill" ? "Confirm delivered" : action === "fail" ? "Mark failed and release value" : "Cancel and release value");
  submit.type = "submit";
  form.append(label, submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (loading) return;
    if (action === "fulfill" && !globalThis.confirm("Confirm that the recipient's selected service or voucher has actually been delivered? This action will debit the reserved gift value.")) return;
    if (action !== "fulfill" && !globalThis.confirm("Release this redemption reservation and return the value to the recipient's available balance?")) return;
    submit.disabled = true;
    try {
      const body = action === "fulfill"
        ? { action, order_id: order.id, provider_reference: input.value.trim() }
        : { action, order_id: order.id, reason: input.value.trim() };
      await callApi(body);
      announce(action === "fulfill" ? "Fulfilment recorded. The reserved gift value has been debited." : "Reservation released. The gift value is available again.");
      await load(true);
    } catch (error) {
      announce(error instanceof Error ? error.message : "The redemption action failed.", true);
      submit.disabled = false;
    }
  });
  return form;
}
function renderOrder(order) {
  const card = node("article", "admin-redemption-card");
  const header = node("div", "admin-redemption-card__header");
  const identity = node("div");
  identity.append(node("p", "admin-redemption-card__eyebrow", "GIFT REFERENCE"),
    node("h2", "admin-redemption-card__reference", order.gift_reference || "Reference unavailable"));
  const badge = node("span", "admin-redemption-card__status", statusLabel(order.status));
  header.append(identity, badge);
  const summary = node("dl", "admin-redemption-card__summary");
  const fields = [
    ["Redemption option", order.option_name_snapshot || order.option_code_snapshot || "Unavailable"],
    ["Type", order.redemption_type_snapshot || "Unavailable"],
    ["Requested value", formatMinor(order.amount_minor, order.currency_code || "NGN", order.currency_exponent ?? 2)],
    ["Requested", date(order.requested_at || order.created_at)],
    ["Order ID", order.id],
  ];
  for (const [term, value] of fields) {
    const wrapper = node("div");
    wrapper.append(node("dt", "", term), node("dd", "", value));
    summary.append(wrapper);
  }
  card.append(header, summary);
  if (order.details && typeof order.details === "object") {
    const details = node("div", "admin-redemption-card__details");
    details.append(node("h3", "", "Fulfilment details"));
    for (const [key, value] of Object.entries(order.details)) {
      if (typeof value !== "string" && typeof value !== "number") continue;
      const row = node("p", "", key.replaceAll("_", " ") + ": " + String(value));
      details.append(row);
    }
    card.append(details);
  }
  if (order.provider_reference) card.append(node("p", "admin-redemption-card__meta", "Provider reference: " + order.provider_reference));
  if (order.failure_reason) card.append(node("p", "admin-redemption-card__meta", "Release reason: " + order.failure_reason));
  if (["pending", "processing"].includes(order.status)) {
    const actions = node("div", "admin-redemption-card__actions");
    actions.append(createActionForm(order, "fulfill"), createActionForm(order, "fail"), createActionForm(order, "cancel"));
    card.append(actions);
  } else {
    card.append(node("p", "admin-redemption-card__meta", "No further action is available for this order."));
  }
  return card;
}
function render() {
  root.replaceChildren();
  if (!orders.length) {
    root.append(node("p", "admin-redemptions-empty", "No redemption orders found for this filter."));
  } else {
    for (const order of orders) root.append(renderOrder(order));
  }
  more.hidden = !hasMore;
  more.disabled = loading;
}
async function load(reset = false) {
  if (loading) return;
  loading = true;
  refresh.disabled = true;
  more.disabled = true;
  if (reset) { offset = 0; orders = []; }
  announce("Loading redemption orders…");
  render();
  try {
    const page = await callApi({ action: "list", status: filter.value, limit: PAGE_SIZE, offset });
    const incoming = Array.isArray(page.orders) ? page.orders : [];
    orders = reset ? incoming : [...orders, ...incoming];
    hasMore = Boolean(page.has_more);
    offset = Number.isInteger(page.next_offset) ? page.next_offset : offset + incoming.length;
    announce(orders.length ? "" : "No redemption orders found for this filter.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "The redemption queue could not be loaded.", true);
  } finally {
    loading = false;
    refresh.disabled = false;
    render();
  }
}
async function start() {
  config = getRuntimeConfig();
  supabase = getSupabaseClient();
  const user = await getVerifiedUser();
  if (!user) { globalThis.location.replace("/auth/login.html"); return; }
  await load(true);
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" || !session) globalThis.location.replace("/auth/login.html");
  });
}
filter.addEventListener("change", () => void load(true));
refresh.addEventListener("click", () => void load(true));
more.addEventListener("click", () => void load(false));
logout.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    const { error } = await signOut();
    if (error) throw error;
    globalThis.location.replace("/auth/login.html");
  } catch (error) {
    announce(error instanceof Error ? error.message : "Sign out failed.", true);
    logout.disabled = false;
  }
});
start().catch((error) => announce(error instanceof Error ? error.message : "The administration page could not be loaded.", true));
