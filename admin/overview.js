import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

const statusBox = document.querySelector("#admin-status");
const accessPanel = document.querySelector("#admin-access-panel");
const accessTitle = document.querySelector("#access-title");
const accessMessage = document.querySelector("#admin-access-message");
const loginLink = document.querySelector("#admin-login-link");
const overviewPanel = document.querySelector("#admin-overview-panel");
const metricGrid = document.querySelector("#admin-metric-grid");
const generatedAt = document.querySelector("#admin-generated-at");
const identity = document.querySelector("#admin-identity");
const signOutButton = document.querySelector("#admin-sign-out");
const refreshButton = document.querySelector("#admin-refresh");

let config;
let supabase;
let busy = false;

const METRICS = Object.freeze([
  ["digital_gifts_total", "Digital Gifts", "Total records"],
  ["surprise_orders_total", "Rewario Surprises", "Total records"],
  ["payments_awaiting_resolution", "Payments awaiting resolution", "Created, pending or processing"],
  ["failed_payments", "Failed payments", "Requires operational review"],
  ["redemptions_awaiting_fulfilment", "Redemptions awaiting fulfilment", "Pending or processing"],
]);

function announce(message, kind = "info") {
  statusBox.textContent = message;
  statusBox.dataset.kind = kind;
  statusBox.hidden = !message;
}

async function requestOverview() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) {
    const expired = new Error("Your secure session has expired. Sign in again.");
    expired.status = 401;
    throw expired;
  }
  const response = await fetch(
    config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/admin-overview",
    {
      method: "GET",
      headers: {
        Authorization: "Bearer " + data.session.access_token,
        Accept: "application/json",
      },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    },
  );
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error("The secure operations service returned an unreadable response."); }
  if (!response.ok || payload?.success !== true) {
    const error = new Error(typeof payload?.message === "string"
      ? payload.message
      : "The operations overview could not be loaded.");
    error.status = response.status;
    throw error;
  }
  return payload.data;
}

function renderMetrics(metrics) {
  metricGrid.replaceChildren();
  for (const [key, title, description] of METRICS) {
    const value = metrics?.[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error("The server returned an invalid aggregate metric.");
    }
    const card = document.createElement("article");
    card.className = "admin-metric-card";
    const label = document.createElement("span");
    label.textContent = title;
    const number = document.createElement("strong");
    number.textContent = new Intl.NumberFormat("en-NG").format(value);
    const note = document.createElement("small");
    note.textContent = description;
    card.append(label, number, note);
    metricGrid.append(card);
  }
}

async function loadOverview() {
  if (busy) return;
  busy = true;
  refreshButton.disabled = true;
  try {
    const data = await requestOverview();
    if (!data || data.scope?.type !== "global" || !data.metrics) {
      throw new Error("The server returned an invalid operations summary.");
    }
    renderMetrics(data.metrics);
    const timestamp = new Date(data.generated_at);
    generatedAt.textContent = Number.isFinite(timestamp.getTime())
      ? "Server snapshot: " + new Intl.DateTimeFormat("en-NG", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "Africa/Lagos",
        }).format(timestamp) + " (WAT)"
      : "Server snapshot time unavailable.";
    overviewPanel.hidden = false;
    accessPanel.hidden = true;
    announce("Operations overview refreshed from the server.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "The operations overview could not be loaded.", "error");
    if (error?.status === 401 || error?.status === 403) {
      overviewPanel.hidden = true;
      accessPanel.hidden = false;
      accessTitle.textContent = error.status === 403
        ? "Dashboard permission required"
        : "Your session has expired";
      accessMessage.textContent = error.status === 403
        ? "Your account is signed in, but the server has not authorised global dashboard access."
        : "Sign in again to continue.";
      loginLink.hidden = error.status !== 401;
    }
  } finally {
    busy = false;
    refreshButton.disabled = false;
  }
}

async function start() {
  try {
    config = getRuntimeConfig();
    supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data?.user) {
      accessTitle.textContent = "Sign in to view operations";
      accessMessage.textContent = "This workspace requires an authenticated administrator with the server-side dashboard permission.";
      loginLink.hidden = false;
      identity.textContent = "Not signed in";
      return;
    }
    identity.textContent = data.user.email || "Authenticated administrator";
    signOutButton.hidden = false;
    await loadOverview();
  } catch (error) {
    announce(error instanceof Error ? error.message : "The administration workspace could not be started.", "error");
  }
}

refreshButton.addEventListener("click", loadOverview);
signOutButton.addEventListener("click", async () => {
  signOutButton.disabled = true;
  try {
    await signOut();
    globalThis.location.assign("/auth/login.html");
  } catch {
    announce("Sign out could not be confirmed. Close this tab after ending your session.", "error");
    signOutButton.disabled = false;
  }
});

start();
