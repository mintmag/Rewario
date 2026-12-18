/**
 * Rewario — Customer notification inbox UI.
 * The caller supplies the configured Supabase browser client and project URL.
 * All API content is inserted as text, never interpreted as HTML.
 */
const PAGE_SIZE = 20;
const ENDPOINT = "/functions/v1/notification-inbox";

export function safeNotificationActionUrl(value, origin = globalThis.location?.origin ?? "") {
  if (typeof value !== "string" || value.length > 2048) return null;
  const candidate = value.trim();
  if (!candidate || candidate.startsWith("//")) return null;
  try {
    const parsed = new URL(candidate, origin || "https://rewario.invalid");
    if (parsed.protocol !== "https:" && parsed.origin !== origin) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch { return null; }
}

export function formatNotificationDate(value, locale = "en-NG") {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Recently";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function validatePage(payload) {
  const data = payload?.data;
  if (!payload?.success || !data || !Array.isArray(data.notifications)) {
    throw new Error(payload?.message || "The inbox response was invalid.");
  }
  return { notifications: data.notifications, pagination: data.pagination ?? { has_more: false, next_offset: null } };
}

export class NotificationInbox {
  constructor({ root, supabase, supabaseUrl, fetchImpl = fetch }) {
    if (!root || typeof root.replaceChildren !== "function") throw new TypeError("A valid notification inbox root element is required.");
    if (!supabase?.auth?.getSession || !supabaseUrl) throw new TypeError("The authenticated Supabase client and project URL are required.");
    this.root = root;
    this.supabase = supabase;
    const parsedSupabaseUrl = new URL(supabaseUrl);
    const localHost = ["localhost", "127.0.0.1"].includes(parsedSupabaseUrl.hostname);
    if ((parsedSupabaseUrl.protocol !== "https:" && !(localHost && parsedSupabaseUrl.protocol === "http:")) ||
        parsedSupabaseUrl.username || parsedSupabaseUrl.password || parsedSupabaseUrl.search || parsedSupabaseUrl.hash) {
      throw new TypeError("The Supabase project URL must be a valid HTTPS origin.");
    }
    this.supabaseUrl = parsedSupabaseUrl.origin;
    this.fetchImpl = fetchImpl;
    this.offset = 0;
    this.unreadOnly = false;
    this.includeArchived = false;
    this.hasMore = false;
    this.loading = false;
    this.notifications = [];
    this.status = "";
    this.render();
    void this.load({ reset: true });
  }

  async request(method, params = {}, body) {
    const { data, error } = await this.supabase.auth.getSession();
    if (error) throw new Error("Your session could not be verified. Please sign in again.");
    const token = data?.session?.access_token;
    if (!token) throw new Error("Please sign in to view your notifications.");
    const url = new URL(this.supabaseUrl + ENDPOINT);
    if (method === "GET") {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      }
    }
    const response = await this.fetchImpl(url.href, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
      credentials: "omit",
    });
    let payload;
    try { payload = await response.json(); } catch {
      throw new Error("The notification service returned an unreadable response.");
    }
    if (!response.ok || payload?.success === false) throw new Error(payload?.message || "The notification request failed.");
    return payload;
  }

  async load({ reset = false } = {}) {
    if (this.loading) return;
    this.loading = true;
    if (reset) { this.offset = 0; this.notifications = []; }
    this.status = "Loading notifications…";
    this.render();
    try {
      const page = validatePage(await this.request("GET", {
        limit: PAGE_SIZE, offset: this.offset,
        unread_only: this.unreadOnly, include_archived: this.includeArchived,
      }));
      this.notifications = reset ? page.notifications : [...this.notifications, ...page.notifications];
      this.hasMore = Boolean(page.pagination.has_more);
      this.offset = Number.isInteger(page.pagination.next_offset) ? page.pagination.next_offset : this.offset + page.notifications.length;
      this.status = this.notifications.length ? "" : "You’re all caught up. New notifications will appear here.";
    } catch (error) {
      this.status = error instanceof Error ? error.message : "Notifications could not be loaded.";
    } finally {
      this.loading = false;
      this.render();
    }
  }

  async update(action, notificationId) {
    if (this.loading) return;
    this.loading = true;
    this.status = "Updating notification…";
    this.render();
    try {
      await this.request("POST", {}, { action, ...(notificationId ? { notification_id: notificationId } : {}) });
      this.loading = false;
      await this.load({ reset: true });
    } catch (error) {
      this.status = error instanceof Error ? error.message : "The notification could not be updated.";
      this.loading = false;
      this.render();
    }
  }

  render() {
    const shell = el("section", "rewario-inbox");
    shell.setAttribute("aria-labelledby", "rewario-inbox-title");
    const heading = el("div", "rewario-inbox__heading");
    const copy = el("div");
    copy.append(
      el("p", "rewario-inbox__eyebrow", "YOUR REWARIO UPDATES"),
      el("h1", "rewario-inbox__title", "Notifications"),
      el("p", "rewario-inbox__intro", "Important updates about your gifts and account, all in one place."),
    );
    const refresh = el("button", "rewario-inbox__button rewar io-inbox__button--quiet", "Refresh");
    refresh.className = "rewario-inbox__button";
    refresh.type = "button";
    refresh.disabled = this.loading;
    refresh.addEventListener("click", () => void this.load({ reset: true }));
    heading.append(copy, refresh);

    const toolbar = el("div", "rewario-inbox__toolbar");
    const unread = el("button", this.unreadOnly ? "rewario-inbox__filter is-active" : "rewario-inbox__filter", "Unread");
    unread.type = "button";
    unread.setAttribute("aria-pressed", String(this.unreadOnly));
    unread.addEventListener("click", () => { this.unreadOnly = !this.unreadOnly; void this.load({ reset: true }); });
    const archived = el("button", this.includeArchived ? "rewario-inbox__filter is-active" : "rewario-inbox__filter", "Include archived");
    archived.type = "button";
    archived.setAttribute("aria-pressed", String(this.includeArchived));
    archived.addEventListener("click", () => { this.includeArchived = !this.includeArchived; void this.load({ reset: true }); });
    const markAll = el("button", "rewario-inbox__text-button", "Mark all as read");
    markAll.type = "button";
    markAll.disabled = this.loading || this.notifications.length === 0;
    markAll.addEventListener("click", () => void this.update("mark_all_read"));
    toolbar.append(unread, archived, markAll);

    const list = el("div", "rewario-inbox__list");
    list.setAttribute("aria-live", "polite");
    for (const item of this.notifications) list.append(this.renderNotification(item));
    const status = el("p", "rewario-inbox__status", this.status);
    status.setAttribute("role", /could not|failed|sign in/i.test(this.status) ? "alert" : "status");
    shell.append(heading, toolbar, list, status);
    if (this.hasMore) {
      const more = el("button", "rewario-inbox__button rewar io-inbox__load-more", "Load more");
      more.className = "rewario-inbox__button rewar io-inbox__load-more";
      more.type = "button";
      more.disabled = this.loading;
      more.addEventListener("click", () => void this.load());
      shell.append(more);
    }
    this.root.replaceChildren(shell);
  }

  renderNotification(item) {
    const card = el("article", item.is_read ? "rewario-inbox__item" : "rewario-inbox__item is-unread");
    const top = el("div", "rewario-inbox__item-top");
    top.append(
      el("h2", "rewario-inbox__item-title", item.title || "Rewario update"),
      el("time", "rewario-inbox__date", formatNotificationDate(item.created_at)),
    );
    const time = top.querySelector("time");
    if (time) time.dateTime = item.created_at || "";
    const message = el("p", "rewario-inbox__message", item.message || "");
    const actions = el("div", "rewario-inbox__actions");
    const actionUrl = safeNotificationActionUrl(item.action_url);
    if (actionUrl) {
      const link = el("a", "rewario-inbox__link", "View details");
      link.href = actionUrl;
      if (new URL(actionUrl).origin !== (globalThis.location?.origin ?? "")) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      actions.append(link);
    }
    const read = el("button", "rewario-inbox__text-button", item.is_read ? "Mark unread" : "Mark as read");
    read.type = "button";
    read.disabled = this.loading;
    read.addEventListener("click", () => void this.update(item.is_read ? "mark_unread" : "mark_read", item.id));
    const archive = el("button", "rewario-inbox__text-button", item.is_archived ? "Restore" : "Archive");
    archive.type = "button";
    archive.disabled = this.loading;
    archive.addEventListener("click", () => void this.update(item.is_archived ? "unarchive" : "archive", item.id));
    actions.append(read, archive);
    card.append(top, message, actions);
    return card;
  }
}

export function mountNotificationInbox(options) {
  return new NotificationInbox(options);
}
