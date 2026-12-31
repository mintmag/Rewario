import { getRuntimeConfig } from "../../js/config.js";
import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";

const config = getRuntimeConfig();
const supabase = getSupabaseClient();
const statusBox = document.querySelector("#security-status");
const banner = document.querySelector("#security-alert-banner");
const workspace = document.querySelector("#security-workspace");
const identity = document.querySelector("#security-identity");
const signOutButton = document.querySelector("#security-sign-out");
const refreshButton = document.querySelector("#security-refresh");
const eventsRoot = document.querySelector("#security-events");
const metricsRoot = document.querySelector("#security-metrics");
const severityFilter = document.querySelector("#security-severity-filter");
const searchInput = document.querySelector("#security-search");
const eventCount = document.querySelector("#security-event-count");
const lastUpdated = document.querySelector("#security-last-updated");
const notificationButton = document.querySelector("#security-enable-notifications");

let allEvents = [];
let seenEventIds = new Set();
let firstLoad = true;
let busy = false;
let polling = null;

function announce(message, kind = "info") {
  statusBox.textContent = message;
  statusBox.dataset.kind = kind;
  statusBox.hidden = !message;
}
function make(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined && value !== null) element.textContent = String(value);
  return element;
}
function formatDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "medium", timeZone: "Africa/Lagos" }).format(date) + " WAT";
}
function title(value) {
  return String(value || "unknown").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
function riskLabel(score) {
  const value = Number(score);
  if (!Number.isFinite(value)) return "Not scored";
  return value + " / 100";
}
async function accessToken() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
  return data.session.access_token;
}
async function api(method = "GET", body = null) {
  const token = await accessToken();
  const headers = { Authorization: "Bearer " + token, apikey: config.supabasePublishableKey, Accept: "application/json" };
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/admin-security-command-centre", {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
  let payload;
  try { payload = await response.json(); } catch { throw new Error("The security service returned an unreadable response."); }
  if (!response.ok || payload?.success !== true) {
    const error = new Error(typeof payload?.message === "string" ? payload.message : "Security information could not be loaded.");
    error.status = response.status;
    throw error;
  }
  return payload.data;
}
function showBrowserAlert(event) {
  if (!("Notification" in globalThis) || Notification.permission !== "granted") return;
  const notification = new Notification("Rewario security alert: " + title(event.severity), {
    body: title(event.event_type) + " · " + (event.source_reference || "IP unavailable") + " · " + (event.region_reference || event.country_code || "Location unavailable"),
    tag: "rewario-security-" + event.id,
    requireInteraction: true,
  });
  notification.onclick = () => { globalThis.focus(); notification.close(); };
}
function renderMetrics(summary) {
  metricsRoot.replaceChildren();
  const items = [
    ["Events in the last 24 hours", summary.events_last_24h ?? 0, "All recorded security events"],
    ["High / critical events", summary.high_critical_last_24h ?? 0, "Elevated risk in the last 24 hours"],
    ["Unacknowledged alerts", summary.pending_alerts ?? 0, "Alerts queued for your review"],
  ];
  for (const [label, value, note] of items) {
    const card = make("article", "admin-metric-card");
    card.append(make("span", "", label), make("strong", "", Number(value).toLocaleString("en-NG")), make("small", "", note));
    metricsRoot.append(card);
  }
}
function buildEventCard(event) {
  const card = make("article", "security-event-card");
  card.dataset.severity = event.severity;
  const top = make("div", "security-event-top");
  const heading = make("div", "security-event-heading");
  heading.append(make("span", "security-severity-pill", title(event.severity)), make("h3", "", title(event.event_type)));
  const time = make("time", "security-event-time", formatDate(event.occurred_at));
  top.append(heading, time);
  const description = make("p", "security-event-description", event.description || "Security event recorded by Rewario.");
  const details = make("dl", "security-event-details");
  const values = [
    ["Actor", event.actor_name || (event.actor_user_id ? "Authenticated user" : "Anonymous / unverified")],
    ["Actor type / role", [event.actor_type, event.actor_role].filter(Boolean).join(" · ") || "Not identified"],
    ["Actor reference", event.actor_reference || event.actor_user_id || "Not identified"],
    ["Affected account", event.affected_user_name || event.affected_user_id || "Not identified"],
    ["Source IP / source reference", event.source_reference || "Unavailable"],
    ["Approximate location", event.region_reference || event.country_code || "Not supplied"],
    ["Risk score", riskLabel(event.risk_score)],
    ["Source", event.source_type || "Not recorded"],
    ["Request ID", event.request_id || "Not recorded"],
  ];
  for (const [label, value] of values) {
    const item = make("div", "security-event-detail");
    item.append(make("dt", "", label), make("dd", "", value));
    details.append(item);
  }
  card.append(top, description, details);
  const metadata = event.metadata && typeof event.metadata === "object" ? event.metadata : {};
  const technical = make("details", "security-event-technical");
  const summary = make("summary", "", "Technical context");
  const content = make("div", "security-event-technical-content");
  const technicalValues = [
    ["Endpoint", metadata.function_name || metadata.request_path],
    ["HTTP method / status", [metadata.http_method, metadata.http_status].filter(Boolean).join(" · ")],
    ["Error code", metadata.error_code],
    ["User agent", metadata.user_agent],
    ["Geo precision", metadata.location_precision],
    ["Evidence source", metadata.client_reported ? "Browser-reported authentication outcome; cross-check Supabase Auth logs" : event.source_type],
    ["Security signal", metadata.signal_reason],
    ["Payment provider", metadata.provider || metadata.provider_code],
    ["Provider transaction ID", metadata.provider_transaction_id],
    ["Provider configuration", metadata.provider_config_id || metadata.config_id],
    ["Role / permission change", [metadata.role_key, metadata.permission_key].filter(Boolean).join(" · ")],
    ["Changed table / operation", [metadata.table_name, metadata.operation].filter(Boolean).join(" · ")],
    ["Admin network change", metadata.admin_network_country_changed ? "Country changed" : metadata.admin_network_ip_changed ? "IP changed" : null],
    ["Super Admin login target", metadata.attempted_super_admin_login ? "Yes" : metadata.attempted_super_admin_reset_request ? "Password reset request" : null],
  ].filter(([, value]) => value !== undefined && value !== null && value !== "");
  for (const [label, value] of technicalValues) {
    const line = make("p");
    line.append(make("strong", "", label + ": "), document.createTextNode(String(value)));
    content.append(line);
  }
  if (!technicalValues.length) content.append(make("p", "", "No additional technical context was captured."));
  technical.append(summary, content);
  card.append(technical);

  const review = event.review;
  const reviewPanel = make("div", "security-review-panel");
  const reviewHeading = make("div", "security-review-heading");
  reviewHeading.append(make("strong", "", review ? "Latest investigation update" : "Investigation required"),
    make("span", "security-review-state", review ? title(review.review_status) : "Not reviewed"));
  reviewPanel.append(reviewHeading);
  if (review) {
    reviewPanel.append(make("p", "security-review-note", review.review_note || "No note was added."));
    reviewPanel.append(make("small", "", "Updated " + formatDate(review.created_at)));
  }
  const controls = make("div", "security-review-controls");
  const state = document.createElement("select");
  state.setAttribute("aria-label", "Investigation status");
  for (const [value, label] of [["acknowledged","Acknowledge"],["investigating","Investigating"],["resolved","Resolved"],["false_positive","False positive"]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    state.append(option);
  }
  if (review?.review_status) state.value = review.review_status;
  const note = document.createElement("textarea");
  note.rows = 2;
  note.maxLength = 4000;
  note.placeholder = "Investigation note (optional). Do not include passwords, PINs, tokens or payment credentials.";
  note.setAttribute("aria-label", "Investigation note");
  const save = make("button", "admin-button admin-button--secondary", "Save investigation update");
  save.type = "button";
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await api("POST", { security_event_id: event.id, review_status: state.value, review_note: note.value });
      await loadEvents(false);
      announce("Investigation update saved. The original security evidence remains unchanged.");
    } catch (error) {
      announce(error instanceof Error ? error.message : "The review could not be saved.", "error");
      save.disabled = false;
    }
  });
  controls.append(state, note, save);
  reviewPanel.append(controls);
  card.append(reviewPanel);
  return card;
}
function renderEvents() {
  const severity = severityFilter.value;
  const query = searchInput.value.trim().toLowerCase();
  const filtered = allEvents.filter((event) => {
    if (severity !== "all") {
      if (severity === "low" && !["low","info"].includes(event.severity)) return false;
      if (severity !== "low" && event.severity !== severity) return false;
    }
    if (!query) return true;
    const searchable = [
      event.event_type,event.severity,event.actor_name,event.actor_user_id,event.actor_role,
      event.source_reference,event.region_reference,event.country_code,event.request_id,
      event.description,event.source_type,event.metadata?.function_name,event.metadata?.request_path,event.metadata?.provider,event.metadata?.provider_transaction_id,event.metadata?.signal_reason,event.metadata?.provider_config_id,event.metadata?.role_key,event.metadata?.permission_key,
    ].filter(Boolean).join(" ").toLowerCase();
    return searchable.includes(query);
  });
  eventsRoot.replaceChildren();
  eventCount.textContent = filtered.length + " of " + allEvents.length + " events";
  if (!filtered.length) {
    eventsRoot.append(make("p", "security-empty", allEvents.length ? "No events match these filters." : "No security events have been recorded yet. Monitoring is active for instrumented Rewario Edge Function requests."));
    return;
  }
  for (const event of filtered) eventsRoot.append(buildEventCard(event));
}
async function loadEvents(notify = true) {
  if (busy) return;
  busy = true;
  refreshButton.disabled = true;
  try {
    const data = await api("GET");
    if (!data || !Array.isArray(data.events) || !data.summary) throw new Error("The security service returned an invalid event list.");
    if (notify && !firstLoad) {
      for (const event of data.events) {
        if (!seenEventIds.has(event.id) && ["high","critical"].includes(event.severity)) showBrowserAlert(event);
      }
    }
    allEvents = data.events;
    seenEventIds = new Set(allEvents.map((event) => event.id));
    firstLoad = false;
    renderMetrics(data.summary);
    renderEvents();
    lastUpdated.textContent = "Last checked " + formatDate(new Date().toISOString()) + " · Refreshes automatically every 30 seconds.";
    banner.hidden = Number(data.summary.pending_alerts || 0) === 0;
    banner.textContent = data.summary.pending_alerts
      ? data.summary.pending_alerts + " high-risk security alert(s) are waiting for your attention."
      : "No unacknowledged security alerts are currently queued.";
    banner.dataset.kind = Number(data.summary.high_critical_last_24h || 0) > 0 ? "warning" : "success";
    workspace.hidden = false;
    announce("Security events loaded from the protected server-side audit store.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "Security monitoring could not be refreshed.", "error");
    if (error?.status === 401 || error?.status === 403) {
      workspace.hidden = true;
    }
  } finally {
    busy = false;
    refreshButton.disabled = false;
  }
}
async function start() {
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data?.user) throw Object.assign(new Error("Sign in with the global Super Admin account."), { status: 401 });
    identity.textContent = data.user.email || "Global Super Admin";
    signOutButton.hidden = false;
    await loadEvents(false);
    polling = globalThis.setInterval(() => {
      if (document.visibilityState === "visible") void loadEvents(true);
    }, 30000);
  } catch (error) {
    announce(error instanceof Error ? error.message : "Access could not be verified.", "error");
    workspace.hidden = true;
  }
}
refreshButton.addEventListener("click", () => void loadEvents(true));
severityFilter.addEventListener("change", renderEvents);
searchInput.addEventListener("input", renderEvents);
notificationButton.addEventListener("click", async () => {
  if (!("Notification" in globalThis)) {
    announce("This browser does not support desktop notifications. Keep the Security Command Centre open for in-app alerts.", "error");
    return;
  }
  const permission = await Notification.requestPermission();
  announce(permission === "granted"
    ? "Browser alerts are enabled for this browser while the Security Command Centre is open."
    : "Browser notifications were not enabled. In-app monitoring will continue while this page is open.");
});
signOutButton.addEventListener("click", async () => {
  await signOut();
  globalThis.location.replace("/auth/login.html");
});
globalThis.addEventListener("beforeunload", () => {
  if (polling) globalThis.clearInterval(polling);
});
void start();
