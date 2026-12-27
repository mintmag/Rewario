import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

const $ = (selector) => document.querySelector(selector);
const statusBox = $("#admin-status"), accessPanel = $("#admin-access-panel");
const accessTitle = $("#access-title"), accessMessage = $("#admin-access-message"), loginLink = $("#admin-login-link");
const panel = $("#state-launch-panel"), grid = $("#state-grid"), search = $("#state-search"), countryFilter = $("#country-filter");
const count = $("#state-count"), refresh = $("#state-refresh"), identity = $("#admin-identity"), signOutButton = $("#admin-sign-out");
let supabase, config, states = [], busy = false;

function announce(message, error = false) {
  statusBox.textContent = message;
  statusBox.dataset.kind = error ? "error" : "info";
  statusBox.hidden = !message;
}
async function token() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) throw Object.assign(new Error("Your secure session has expired. Sign in again."), { status: 401 });
  return data.session.access_token;
}
async function api(method = "GET", body = null) {
  const accessToken = await token();
  const headers = { Authorization: "Bearer " + accessToken, Accept: "application/json" };
  if (body) { headers["Content-Type"] = "application/json"; headers["Idempotency-Key"] = crypto.randomUUID(); }
  const response = await fetch(config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/admin-state-customer-launch", {
    method, headers, body: body ? JSON.stringify(body) : undefined, cache: "no-store", credentials: "omit", redirect: "error",
  });
  let payload;
  try { payload = await response.json(); } catch { throw new Error("The state launch service returned an unreadable response."); }
  if (!response.ok || payload?.success !== true) throw Object.assign(new Error(payload?.message || "State launch settings could not be loaded."), { status: response.status });
  return payload.data;
}
function field(labelText, value = "", placeholder = "") {
  const wrap = document.createElement("div"); wrap.className = "sl-field";
  const label = document.createElement("label"); label.textContent = labelText;
  const input = document.createElement("textarea"); input.rows = 2; input.maxLength = 2000; input.value = value || ""; input.placeholder = placeholder;
  wrap.append(label, input); return { wrap, input };
}
function render() {
  const query = search.value.trim().toLocaleLowerCase();
  const visible = states.filter(state => (countryFilter.value === "all" || state.country_code === countryFilter.value) &&
    (!query || (state.state_name + " " + state.state_code + " " + state.country_code).toLocaleLowerCase().includes(query)));
  count.textContent = visible.length.toLocaleString("en-NG") + " of " + states.length.toLocaleString("en-NG") + " territories";
  grid.replaceChildren();
  if (!visible.length) { const empty = document.createElement("div"); empty.className = "sl-empty"; empty.textContent = "No states or territories match this search."; grid.append(empty); return; }
  for (const state of visible) {
    const card = document.createElement("article"); card.className = "sl-card";
    const heading = document.createElement("div");
    const h = document.createElement("h3"); h.textContent = state.state_name + " · " + state.country_code;
    const meta = document.createElement("p"); meta.className = "sl-meta"; meta.textContent = state.state_code + " · Configuration version " + state.version;
    const badge = document.createElement("span"); badge.className = "sl-status"; badge.dataset.state = state.launch_state; badge.textContent = state.launch_state.replaceAll("_", " ").toUpperCase();
    heading.append(h, meta, badge); card.append(heading);
    const readiness = document.createElement("div"); readiness.className = "sl-readiness";
    const digital = document.createElement("fieldset"), digitalLegend = document.createElement("legend"); digitalLegend.textContent = "Digital redemption network";
    const digitalLabel = document.createElement("label"); digitalLabel.className = "sl-check";
    const digitalCheck = document.createElement("input"); digitalCheck.type = "checkbox"; digitalCheck.checked = state.digital_redemption_ready === true;
    const digitalText = document.createElement("span"); digitalText.textContent = "Approved statewide network readiness";
    digitalLabel.append(digitalCheck, digitalText); digital.append(digitalLegend, digitalLabel);
    const digitalNote = field("Evidence / readiness notes", state.digital_readiness_note, "Active eligible merchants, partner services, branch reach and operational checks…");
    digital.append(digitalNote.wrap);
    const physical = document.createElement("fieldset"), physicalLegend = document.createElement("legend"); physicalLegend.textContent = "Surprises physical fulfilment";
    const physicalLabel = document.createElement("label"); physicalLabel.className = "sl-check";
    const physicalCheck = document.createElement("input"); physicalCheck.type = "checkbox"; physicalCheck.checked = state.surprises_fulfilment_ready === true;
    const physicalText = document.createElement("span"); physicalText.textContent = "Approved statewide delivery capacity";
    physicalLabel.append(physicalCheck, physicalText); physical.append(physicalLegend, physicalLabel);
    const physicalNote = field("Evidence / readiness notes", state.surprises_readiness_note, "Statewide dispatch coverage, fulfilment partners, capacity, schedules and contingency…");
    physical.append(physicalNote.wrap);
    readiness.append(digital, physical); card.append(readiness);
    const actions = document.createElement("div"); actions.className = "sl-actions";
    const launchSelect = document.createElement("select"); launchSelect.setAttribute("aria-label", "Customer launch state");
    for (const value of ["disabled", "enabled", "paused"]) { const option = document.createElement("option"); option.value = value; option.textContent = value.replaceAll("_", " "); launchSelect.append(option); }
    launchSelect.value = state.launch_state;
    const reason = field("Reason for this change", "", "Readiness approval, launch decision or suspension reason…");
    const save = document.createElement("button"); save.type = "button"; save.textContent = "Save state decision";
    save.addEventListener("click", async () => {
      if (!reason.input.value.trim()) { announce("Enter a reason before saving " + state.state_name + ".", true); reason.input.focus(); return; }
      if (launchSelect.value === "enabled" && (!digitalCheck.checked || !physicalCheck.checked || digitalNote.input.value.trim().length < 8 || physicalNote.input.value.trim().length < 8)) {
        announce("Both readiness approvals and evidence notes of at least eight characters are required before enabling " + state.state_name + ".", true); return;
      }
      save.disabled = true;
      try {
        const result = await api("POST", {
          state_id: state.state_id, requested_state: launchSelect.value,
          digital_redemption_ready: digitalCheck.checked, digital_readiness_note: digitalNote.input.value.trim() || null,
          surprises_fulfilment_ready: physicalCheck.checked, surprises_readiness_note: physicalNote.input.value.trim() || null,
          reason: reason.input.value.trim(), expected_version: state.version,
        });
        announce(state.state_name + " updated. Customer launch state: " + result.launch_state + ".");
        await load();
      } catch (error) { announce(error.message || "The state launch change could not be saved.", true); if (error.status === 401 || error.status === 403) showAccess(error); }
      finally { save.disabled = false; }
    });
    actions.append(launchSelect, save);
    card.append(reason.wrap, actions);
    const foot = document.createElement("p"); foot.className = "sl-footnote";
    foot.textContent = "Last updated: " + (state.updated_at ? new Date(state.updated_at).toLocaleString("en-NG") : "Not yet configured") + ". City/LGA setup is not a separate customer launch condition.";
    card.append(foot); grid.append(card);
  }
}
function showAccess(error) {
  panel.hidden = true; accessPanel.hidden = false;
  accessTitle.textContent = error.status === 403 ? "Global launch permission required" : "Sign in to continue";
  accessMessage.textContent = error.status === 403
    ? "Your account is authenticated but is not authorised for global state launch governance."
    : "Your secure session has expired. Sign in again.";
  loginLink.hidden = error.status !== 401;
}
async function load() {
  if (busy) return; busy = true; refresh.disabled = true;
  try {
    const data = await api();
    if (!Array.isArray(data?.states)) throw new Error("The server returned an invalid state launch list.");
    states = data.states; panel.hidden = false; accessPanel.hidden = true; render();
    announce("State launch readiness loaded from the secure administration service.");
  } catch (error) { announce(error.message || "State launch settings could not be loaded.", true); if (error.status === 401 || error.status === 403) showAccess(error); }
  finally { busy = false; refresh.disabled = false; }
}
async function start() {
  try {
    config = getRuntimeConfig(); supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data?.user) { showAccess({ status: 401 }); identity.textContent = "Not signed in"; return; }
    identity.textContent = data.user.email || "Authenticated administrator"; signOutButton.hidden = false;
    await load();
  } catch (error) { announce(error.message || "The administration page could not be started.", true); }
}
search.addEventListener("input", render); countryFilter.addEventListener("change", render); refresh.addEventListener("click", load);
signOutButton.addEventListener("click", async () => { signOutButton.disabled = true; try { await signOut(); globalThis.location.assign("/auth/login.html"); } catch { announce("Sign out could not be confirmed.", true); signOutButton.disabled = false; } });
start();
