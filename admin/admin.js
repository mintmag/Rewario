import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

let config;
let supabase;
const statusBox = document.querySelector("#admin-status");
const accessPanel = document.querySelector("#admin-access-panel");
const accessTitle = document.querySelector("#access-title");
const accessMessage = document.querySelector("#admin-access-message");
const loginLink = document.querySelector("#admin-login-link");
const servicesPanel = document.querySelector("#admin-services");
const serviceGrid = document.querySelector("#admin-service-grid");
const identity = document.querySelector("#admin-identity");
const signOutButton = document.querySelector("#admin-sign-out");
const refreshButton = document.querySelector("#admin-refresh");

const SERVICE_META = Object.freeze({
  digital_gift_cards: {
    title: "Digital Gift Cards",
    description: "Digital value gifts, secure envelope reveal, recipient choice and redemption.",
  },
  rewario_surprises: {
    title: "Rewario Surprises",
    description: "Physical card-only orders and future product-plus-card surprise fulfilment.",
  },
});
const STATE_LABELS = Object.freeze({
  disabled: "Disabled",
  coming_soon: "Coming soon",
  enabled: "Enabled",
  paused: "Paused",
});

let services = [];
let busy = false;

function announce(message, kind = "info") {
  statusBox.textContent = message;
  statusBox.dataset.kind = kind;
  statusBox.hidden = !message;
}
function make(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}
function formatDate(value) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date)
    : "Not recorded";
}
async function accessToken() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) {
    throw new Error("Your secure session has expired. Sign in again.");
  }
  return data.session.access_token;
}
async function apiRequest(method, body, idempotencyKey) {
  const token = await accessToken();
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  if (body) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const response = await fetch(config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/admin-service-launch", {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error("The secure administration service returned an unreadable response."); }
  if (!response.ok || payload?.success !== true) {
    const message = typeof payload?.message === "string"
      ? payload.message
      : "The administration request could not be completed.";
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return payload.data;
}
function buildServiceCard(service) {
  const meta = SERVICE_META[service.service_code];
  if (!meta) return null;
  const card = make("article", "admin-service-card");
  const top = make("div", "admin-service-card__top");
  const heading = make("div");
  heading.append(
    make("h3", "", meta.title),
    make("p", "admin-service-card__code", service.service_code.replaceAll("_", " ").toUpperCase()),
  );
  const badge = make("span", "admin-state-pill", STATE_LABELS[service.launch_state] ?? service.launch_state);
  badge.dataset.state = service.launch_state;
  top.append(heading, badge);
  const metaGrid = make("div", "admin-service-card__meta");
  for (const [label, value] of [
    ["Configuration version", String(service.version)],
    ["Last changed", formatDate(service.updated_at)],
  ]) {
    const item = make("div");
    item.append(make("span", "", label), make("strong", "", value));
    metaGrid.append(item);
  }
  const readiness = make("div", "admin-readiness",
    service.enforcement_ready
      ? "Transaction-entry enforcement is marked ready (" + (service.enforcement_version || "verified") + ")."
      : "Launch is locked. The transaction-entry security checks have not yet been promoted as production-ready.");
  readiness.dataset.ready = String(service.enforcement_ready === true);

  const form = make("form", "admin-service-form");
  const stateLabel = make("label", "admin-field", "New service state");
  const select = make("select");
  select.name = "requested_state";
  select.required = true;
  for (const [value, label] of Object.entries(STATE_LABELS)) {
    const option = make("option", "", label);
    option.value = value;
    if (value === "enabled" && service.enforcement_ready !== true) {
      option.disabled = true;
      option.textContent = "Enabled — security readiness pending";
    }
    select.append(option);
  }
  select.value = service.launch_state;
  stateLabel.append(select);

  const reasonLabel = make("label", "admin-field", "Reason for this change");
  const reason = make("textarea");
  reason.name = "reason";
  reason.required = true;
  reason.maxLength = 1000;
  reason.placeholder = "Record the operational reason. This is retained in the administrator audit history.";
  reasonLabel.append(reason);

  const actions = make("div", "admin-form-actions");
  const version = make("small", "", "Expected version: " + service.version);
  const submit = make("button", "admin-button admin-button--primary", "Save service state");
  submit.type = "submit";
  actions.append(version, submit);
  form.append(stateLabel, reasonLabel, actions);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const requestedState = select.value;
    const changeReason = reason.value.trim();
    if (!changeReason) {
      announce("Enter a reason before changing " + meta.title + ".", "error");
      reason.focus();
      return;
    }
    if (requestedState === "enabled" && service.enforcement_ready !== true) {
      announce(meta.title + " cannot be enabled until the server-side readiness gate is promoted after verification.", "error");
      return;
    }
    const confirmation = "Change " + meta.title + " from " +
      (STATE_LABELS[service.launch_state] ?? service.launch_state) + " to " +
      (STATE_LABELS[requestedState] ?? requestedState) + "?";
    if (!globalThis.confirm(confirmation)) return;
    busy = true;
    submit.disabled = true;
    try {
      await apiRequest("POST", {
        service_code: service.service_code,
        requested_state: requestedState,
        reason: changeReason,
        expected_version: Number(service.version),
      }, globalThis.crypto.randomUUID());
      await loadServices();
      announce(meta.title + " state change was confirmed by the server.");
    } catch (error) {
      announce(error instanceof Error ? error.message : "The service state could not be changed.", "error");
      if (error?.status === 401) {
        accessPanel.hidden = false;
        servicesPanel.hidden = true;
        accessTitle.textContent = "Your session has expired";
        accessMessage.textContent = "Sign in again to continue.";
        loginLink.hidden = false;
      }
    } finally {
      busy = false;
      submit.disabled = false;
    }
  });
  card.append(top, metaGrid, readiness, form);
  return card;
}
function renderServices() {
  serviceGrid.replaceChildren();
  for (const service of services) {
    const card = buildServiceCard(service);
    if (card) serviceGrid.append(card);
  }
}
async function loadServices() {
  refreshButton.disabled = true;
  try {
    const data = await apiRequest("GET");
    if (!data || !Array.isArray(data.services)) throw new Error("The server returned an invalid service configuration.");
    services = data.services;
    renderServices();
    servicesPanel.hidden = false;
    accessPanel.hidden = true;
    announce("Authoritative service settings loaded. Changes are recorded by the server.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "Service settings could not be loaded.", "error");
    if (error?.status === 403 || error?.status === 401) {
      accessPanel.hidden = false;
      servicesPanel.hidden = true;
      accessTitle.textContent = error.status === 403 ? "Administrator permission required" : "Your session has expired";
      accessMessage.textContent = error.status === 403
        ? "Your account is signed in, but the server has not authorised global service-launch management."
        : "Sign in again to continue.";
      loginLink.hidden = error.status === 403;
    } else {
      throw error;
    }
  } finally {
    refreshButton.disabled = false;
  }
}
async function start() {
  try {
    config = getRuntimeConfig();
    supabase = getSupabaseClient();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Rewario's browser configuration is unavailable.";
    accessTitle.textContent = "Administration is not configured yet";
    accessMessage.textContent = message;
    announce(message, "error");
    return;
  }
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data?.user) {
      accessTitle.textContent = "Sign in to administer Rewario";
      accessMessage.textContent = "This workspace is restricted to the super administrator and explicitly delegated global administrators.";
      loginLink.hidden = false;
      identity.textContent = "Not signed in";
      return;
    }
    identity.textContent = data.user.email || "Authenticated administrator";
    signOutButton.hidden = false;
    await loadServices();
  } catch (error) {
    announce(error instanceof Error ? error.message : "The administration workspace could not be started.", "error");
  }
}
refreshButton.addEventListener("click", () => loadServices().catch(error => announce(error.message, "error")));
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
