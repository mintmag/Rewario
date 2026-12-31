import { getSupabaseClient } from "./supabase.js";
import { getVerifiedUser, signOut } from "./auth.js";
import { watchForSignOut } from "./session-guard.js";
import { SUPPORT_CATEGORIES, createSupportTicket, listSupportTickets, replyToSupportTicket } from "./services/support.service.js";
import { getPublicErrorMessage } from "./error-handler.js";

const form = document.querySelector("#support-form");
const status = document.querySelector("#support-status");
const list = document.querySelector("#support-ticket-list");
const submit = document.querySelector("#support-submit");
const refresh = document.querySelector("#support-refresh");
const logout = document.querySelector("#sign-out");
const category = document.querySelector("#support-category");
let stopWatchingSession;

function feedback(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}
function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function dateLabel(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date)
    : "Date unavailable";
}
function renderTickets(tickets) {
  list.replaceChildren();
  if (!tickets.length) {
    list.append(node("p", "support-empty", "You have not opened a support case yet."));
    return;
  }
  for (const ticket of tickets) {
    const card = node("article", "support-ticket");
    const top = node("div", "support-ticket-top");
    top.append(node("span", "support-ticket-reference", ticket.ticket_reference || "Case"));
    const stateLabels = {
      open: "Open",
      awaiting_customer: "Your reply needed",
      in_progress: "Being reviewed",
      resolved: "Resolved",
      closed: "Closed",
      cancelled: "Cancelled"
    };
    const state = node("span", "support-ticket-state", stateLabels[ticket.ticket_status] || "In progress");
    top.append(state);
    card.append(top);
    card.append(node("h3", "", ticket.subject || "Support request"));
    card.append(node("p", "support-ticket-meta", (ticket.ticket_category || "other").replaceAll("_", " ") + " · " + dateLabel(ticket.created_at)));
    const last = Array.isArray(ticket.messages) ? ticket.messages.at(-1) : null;
    if (last?.message_body) card.append(node("p", "support-ticket-message", last.message_body));
    const replyForm = document.createElement("form");
    replyForm.className = "support-reply-form";
    const replyBox = document.createElement("textarea");
    replyBox.rows = 2;
    replyBox.maxLength = 4000;
    replyBox.required = true;
    replyBox.minLength = 2;
    replyBox.placeholder = "Write a reply to this case…";
    replyBox.setAttribute("aria-label", "Reply to support case " + ticket.ticket_reference);
    const replyButton = node("button", "button button-secondary", "Send reply");
    replyButton.type = "submit";
    if (["closed","cancelled"].includes(ticket.ticket_status)) {
      replyBox.disabled = true;
      replyButton.disabled = true;
      replyButton.textContent = "Case closed";
    }
    replyForm.append(replyBox, replyButton);
    replyForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (replyButton.disabled) return;
      replyButton.disabled = true;
      try {
        await replyToSupportTicket(ticket.id, replyBox.value);
        feedback("Your reply was added to " + ticket.ticket_reference + ".", "success");
        await loadTickets();
      } catch (error) {
        feedback(getPublicErrorMessage(error, "Your reply could not be sent. Please try again."), "error");
        replyButton.disabled = false;
      }
    });
    card.append(replyForm);
    list.append(card);
  }
}
async function loadTickets() {
  refresh.disabled = true;
  list.replaceChildren(node("p", "support-empty", "Loading your support history…"));
  try {
    const result = await listSupportTickets({ limit: 30, offset: 0 });
    renderTickets(result.tickets);
  } catch (error) {
    list.replaceChildren(node("p", "support-empty support-error", getPublicErrorMessage(error, "Your support history could not be loaded. Please try again.")));
  } finally {
    refresh.disabled = false;
  }
}

for (const item of SUPPORT_CATEGORIES) {
  const option = document.createElement("option");
  option.value = item.value;
  option.textContent = item.label;
  category.append(option);
}

try {
  const supabase = getSupabaseClient();
  const user = await getVerifiedUser();
  if (!user) {
    globalThis.location.replace("/auth/login.html");
  } else {
    stopWatchingSession = watchForSignOut(supabase, () => {
      stopWatchingSession?.();
      globalThis.location.replace("/auth/login.html");
    });
    await loadTickets();
  }
} catch (error) {
  feedback(getPublicErrorMessage(error, "Customer support is not available just now. Please try again."), "error");
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  const data = new FormData(form);
  submit.disabled = true;
  feedback("Submitting your support case…");
  try {
    const result = await createSupportTicket({
      category: String(data.get("category")),
      subject: String(data.get("subject")).trim(),
      message: String(data.get("message")).trim(),
      preferred_contact_channel: "in_app",
    });
    feedback("Your case " + result.ticket_reference + " has been received. Keep this reference for follow-up.", "success");
    form.reset();
    category.value = SUPPORT_CATEGORIES[0].value;
    await loadTickets();
  } catch (error) {
    feedback(getPublicErrorMessage(error, "Your support case could not be submitted. Please try again."), "error");
  } finally {
    submit.disabled = false;
  }
});
refresh?.addEventListener("click", () => void loadTickets());
logout?.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    const { error } = await signOut();
    if (error) throw error;
    globalThis.location.replace("/auth/login.html");
  } catch {
    feedback("You could not be signed out. Please try again.", "error");
    logout.disabled = false;
  }
});
