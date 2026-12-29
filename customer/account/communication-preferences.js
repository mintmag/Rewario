import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";
import { createCommunicationPreferencesService } from "/js/services/communication-preferences.service.js";
import { getPublicErrorMessage, showStatusMessage } from "/js/error-handler.js";

const root = document.querySelector("#communication-preferences-root");
const status = document.querySelector("#communication-preferences-status");
let service;
let state;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => {
    const escaped = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return escaped[character];
  });
}
function preferenceReceipt(value) {
  if (!value?.updatedAt) return "No choice recorded yet";
  const date = new Date(value.updatedAt);
  if (!Number.isFinite(date.getTime())) return "Preference recorded";
  return "Recorded " + new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}
function preferenceLabel(value) {
  if (value === "opted_in") return "Allowed";
  if (value === "opted_out") return "Stopped";
  return "Not set";
}
function renderChannel(channel, label, description, data) {
  const available = data?.available === true;
  const contact = escapeHtml(data?.contact || "Not available");
  const purposes = [
    { key: "support", title: "Support messages", detail: "Replies and updates about help you have requested." },
    { key: "marketing", title: "Offers and inspiration", detail: "Optional Rewario offers, launches and gifting inspiration." },
  ];
  return `<section class="preference-channel" aria-labelledby="preference-${channel}-title">
    <div class="preference-channel-heading"><div><p class="eyebrow">CONTACT CHANNEL</p><h2 id="preference-${channel}-title">${label}</h2><p>${description}</p></div><span class="preference-contact">${contact}</span></div>
    ${available ? purposes.map(item => {
      const current = data.preferences?.[item.key]?.status || "not_set";
      return `<div class="preference-row" data-preference-row="${channel}-${item.key}">
        <div class="preference-copy"><h3>${item.title}</h3><p>${item.detail}</p><span class="preference-current" data-preference-status="${channel}-${item.key}">${preferenceLabel(current)} · ${preferenceReceipt(data.preferences?.[item.key])}</span></div>
        <div class="preference-actions">
          <button type="button" class="button button-secondary" data-preference-action="opted_in" data-channel="${channel}" data-purpose="${item.key}" aria-pressed="${current === "opted_in"}">Allow</button>
          <button type="button" class="button button-secondary" data-preference-action="opted_out" data-channel="${channel}" data-purpose="${item.key}" aria-pressed="${current === "opted_out"}">Stop</button>
        </div>
      </div>`;
    }).join("") : `<p class="preference-unavailable">${channel === "email" ? "A verified email address and the Rewario email channel are required before you can change this setting." : "A verified phone number and the Rewario WhatsApp channel are required before you can change this setting."}</p>`}
  </section>`;
}
function render(data) {
  state = data;
  root.innerHTML = [
    renderChannel("email", "Email", "Messages sent to your verified email address.", data.channels.email),
    renderChannel("whatsapp", "WhatsApp", "Messages sent to your verified WhatsApp number.", data.channels.whatsapp),
    `<section class="preference-channel preference-channel-disabled"><div class="preference-channel-heading"><div><p class="eyebrow">CONTACT CHANNEL</p><h2>SMS</h2><p>Text messages to your mobile number.</p></div><span class="preference-contact">Not available</span></div><p class="preference-unavailable">SMS preference controls will appear here when this channel is available for your account.</p></section>`,
  ].join("");
}
async function load() {
  const data = await service.load();
  render(data);
}
try {
  const config = getRuntimeConfig();
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  if (!data?.user?.id) {
    globalThis.location.replace("/auth/login.html");
  } else {
    watchForSignOut(supabase, () => globalThis.location.replace("/auth/login.html"));
    service = createCommunicationPreferencesService({ supabase, supabaseUrl: config.supabaseUrl });
    await load();
  }
} catch (error) {
  showStatusMessage(status, getPublicErrorMessage(error, "Your communication preferences could not be loaded. Please try again."), { kind: "error" });
}
root?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-preference-action]");
  if (!button || button.disabled) return;
  const { channel, purpose, preferenceAction } = {
    channel: button.dataset.channel,
    purpose: button.dataset.purpose,
    preferenceAction: button.dataset.preferenceAction,
  };
  if (!service || !["email", "whatsapp"].includes(channel) || !["support", "marketing"].includes(purpose) ||
      !["opted_in", "opted_out"].includes(preferenceAction)) return;
  const siblings = [...root.querySelectorAll(`[data-channel="${channel}"][data-purpose="${purpose}"]`)];
  siblings.forEach(item => item.disabled = true);
  showStatusMessage(status, "Saving your choice…");
  try {
    await service.update({ channel, purpose, status: preferenceAction });
    await load();
    showStatusMessage(status, "Your communication preference has been saved.", { kind: "success" });
  } catch (error) {
    showStatusMessage(status, getPublicErrorMessage(error, "Your choice could not be saved. Please try again."), { kind: "error" });
    siblings.forEach(item => item.disabled = false);
  }
});
