import { formatMinor } from "./gift-redemption-contract.js";

const PAGE_SIZE = 10;
const STATUS_OPTIONS = [
  ["", "All gifts"],
  ["payment_pending", "Awaiting payment"],
  ["paid", "Paid"],
  ["activated", "Preparing"],
  ["delivered", "Delivered"],
  ["scheduled", "Scheduled"],
  ["opened", "Opened"],
  ["partially_redeemed", "Partially redeemed"],
  ["redeemed", "Redeemed"],
  ["expired", "Expired"],
  ["refunded", "Refunded"],
  ["cancelled", "Cancelled"],
  ["draft", "Draft"],
];

const STATUS_LABELS = Object.fromEntries(STATUS_OPTIONS.filter(([value]) => value).map(([value, label]) => [value, label]));

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function formatDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export class SentGiftsHistory {
  constructor({ root, supabase, supabaseUrl, fetchImpl = fetch }) {
    if (!root || typeof root.replaceChildren !== "function") throw new TypeError("A sent-gifts history root element is required.");
    if (!supabase?.auth?.getSession || !supabaseUrl) throw new TypeError("The authenticated Supabase client and project URL are required.");
    const parsed = new URL(supabaseUrl);
    const localHost = ["localhost", "127.0.0.1"].includes(parsed.hostname);
    if ((parsed.protocol !== "https:" && !(localHost && parsed.protocol === "http:")) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new TypeError("The Supabase project URL must be a valid HTTPS origin.");
    }
    this.root = root;
    this.supabase = supabase;
    this.supabaseUrl = parsed.origin;
    this.fetchImpl = fetchImpl;
    this.statusFilter = "";
    this.offset = 0;
    this.hasMore = false;
    this.loading = false;
    this.gifts = [];
    this.message = "";
    this.render();
    void this.load(true);
  }

  async request() {
    const { data, error } = await this.supabase.auth.getSession();
    if (error || !data?.session?.access_token) throw new Error("Please sign in again to view the gifts you sent.");
    const url = new URL(this.supabaseUrl + "/functions/v1/list-sent-gifts");
    url.searchParams.set("limit", String(PAGE_SIZE));
    url.searchParams.set("offset", String(this.offset));
    if (this.statusFilter) url.searchParams.set("status", this.statusFilter);
    const response = await this.fetchImpl(url.href, {
      method: "GET",
      headers: { Authorization: "Bearer " + data.session.access_token },
      cache: "no-store",
      credentials: "omit",
    });
    let payload;
    try { payload = await response.json(); } catch { throw new Error("The gift-history service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "Your sent gifts could not be loaded.");
    if (!Array.isArray(payload?.data?.gifts)) throw new Error("The gift-history response was invalid.");
    return payload.data;
  }

  async load(reset = false, { preserveOnError = false } = {}) {
    if (this.loading) return;
    const previous = reset && preserveOnError
      ? { gifts: this.gifts, offset: this.offset, hasMore: this.hasMore }
      : null;
    this.loading = true;
    if (reset) { this.offset = 0; this.gifts = []; this.hasMore = false; }
    this.message = "Loading your gifts…";
    this.render();
    try {
      const page = await this.request();
      this.gifts = reset ? page.gifts : [...this.gifts, ...page.gifts];
      this.hasMore = Boolean(page.pagination?.has_more);
      this.offset = Number.isInteger(page.pagination?.next_offset) ? page.pagination.next_offset : this.offset + page.gifts.length;
      this.message = this.gifts.length ? "" : "You have not sent any gifts in this category yet.";
    } catch (error) {
      if (previous) {
        this.gifts = previous.gifts;
        this.offset = previous.offset;
        this.hasMore = previous.hasMore;
      }
      this.message = error instanceof Error ? error.message : "Your sent gifts could not be loaded.";
    } finally {
      this.loading = false;
      this.render();
    }
  }

  render() {
    const section = element("section", "sent-gifts");
    section.setAttribute("aria-labelledby", "sent-gifts-title");
    const heading = element("div", "sent-gifts__heading");
    const intro = element("div");
    intro.append(
      element("p", "sent-gifts__eyebrow", "YOUR GIFT ACTIVITY"),
      element("h2", "sent-gifts__title", "Gifts you’ve sent"),
      element("p", "sent-gifts__intro", "Follow the status and available value of your digital gifts."),
    );
    const controls = element("div", "sent-gifts__controls");
    const refresh = element("button", "sent-gifts__refresh", this.loading ? "Refreshing…" : "Refresh status");
    refresh.type = "button";
    refresh.disabled = this.loading;
    refresh.setAttribute("aria-label", "Refresh sent gift statuses");
    refresh.addEventListener("click", () => void this.load(true, { preserveOnError: true }));
    controls.append(refresh);

    const filter = element("select", "sent-gifts__filter");
    filter.setAttribute("aria-label", "Filter gifts by status");
    for (const [value, label] of STATUS_OPTIONS) {
      const option = element("option", "", label);
      option.value = value;
      option.selected = value === this.statusFilter;
      filter.append(option);
    }
    filter.disabled = this.loading;
    filter.addEventListener("change", () => {
      this.statusFilter = filter.value;
      void this.load(true);
    });
    controls.append(filter);
    heading.append(intro, controls);

    const list = element("div", "sent-gifts__list");
    list.setAttribute("aria-live", "polite");
    for (const gift of this.gifts) list.append(this.renderGift(gift));
    const message = element("p", "sent-gifts__message", this.message);
    message.setAttribute("role", /could not|sign in|invalid/i.test(this.message) ? "alert" : "status");
    section.append(heading, list, message);
    if (this.hasMore) {
      const more = element("button", "sent-gifts__more", this.loading ? "Loading…" : "Load more gifts");
      more.type = "button";
      more.disabled = this.loading;
      more.addEventListener("click", () => void this.load(false));
      section.append(more);
    }
    this.root.replaceChildren(section);
  }

  async copyReference(reference, button) {
    if (!globalThis.isSecureContext || !navigator.clipboard?.writeText) {
      this.message = "Copying is unavailable in this browser. You can select the gift reference above and copy it manually.";
      const message = this.root.querySelector(".sent-gifts__message");
      if (message) {
        message.textContent = this.message;
        message.setAttribute("role", "status");
      }
      return;
    }
    button.disabled = true;
    try {
      await navigator.clipboard.writeText(reference);
      button.textContent = "Copied";
      this.message = "Gift reference copied. It is a reference only; never share your reveal PIN or redemption secret with anyone.";
    } catch {
      this.message = "The gift reference could not be copied. Please select it above and copy it manually.";
    } finally {
      button.disabled = false;
      const message = this.root.querySelector(".sent-gifts__message");
      if (message) {
        message.textContent = this.message;
        message.setAttribute("role", "status");
      }
    }
  }

  renderGift(gift) {
    const card = element("article", "sent-gifts__card");
    const top = element("div", "sent-gifts__card-top");
    const identity = element("div");
    identity.append(
      element("p", "sent-gifts__reference-label", "GIFT REFERENCE"),
      element("h3", "sent-gifts__reference", gift.gift_reference || "Reference unavailable"),
    );
    const identityActions = element("div", "sent-gifts__identity-actions");
    if (typeof gift.gift_reference === "string" && gift.gift_reference.trim()) {
      const copy = element("button", "sent-gifts__copy", "Copy reference");
      copy.type = "button";
      copy.setAttribute("aria-label", "Copy gift reference " + gift.gift_reference);
      copy.addEventListener("click", () => void this.copyReference(gift.gift_reference, copy));
      identityActions.append(copy);
    }
    identity.append(identityActions);
    const status = element("span", "sent-gifts__status sent-gifts__status--" + String(gift.status || "unknown").replace(/[^a-z_]/g, ""), STATUS_LABELS[gift.status] || "Status unavailable");
    top.append(identity, status);

    const values = element("div", "sent-gifts__values");
    const original = element("div");
    original.append(element("span", "", "Gift value"), element("strong", "", formatMinor(gift.original_value_minor, gift.currency_code, gift.currency_exponent)));
    const available = element("div");
    available.append(element("span", "", "Available to redeem"), element("strong", "", formatMinor(gift.remaining_value_minor, gift.currency_code, gift.currency_exponent)));
    values.append(original, available);

    const meta = element("p", "sent-gifts__date", "Created " + formatDate(gift.created_at));
    if (gift.recipient_name) meta.textContent += " · For " + gift.recipient_name;
    card.append(top, values, meta);

    const milestones = [
      ["activated_at", "Gift activated"],
      ["scheduled_delivery_at", "Scheduled delivery"],
      ["delivered_at", "Delivered"],
      ["opened_at", "Opened by recipient"],
      ["fully_redeemed_at", "Fully redeemed"],
      ["refunded_at", "Refunded"],
      ["cancelled_at", "Cancelled"],
    ];
    const completedMilestones = milestones
      .filter(([field]) => gift[field])
      .map(([field, label]) => ({ label, date: formatDate(gift[field]) }));
    if (completedMilestones.length) {
      const timeline = element("ol", "sent-gifts__timeline");
      timeline.setAttribute("aria-label", "Gift lifecycle timeline");
      for (const milestone of completedMilestones) {
        const entry = element("li", "sent-gifts__milestone");
        entry.append(
          element("strong", "sent-gifts__milestone-label", milestone.label),
          element("span", "sent-gifts__milestone-date", milestone.date),
        );
        timeline.append(entry);
      }
      card.append(timeline);
    }
    return card;
  }
}

export function mountSentGiftsHistory(options) {
  return new SentGiftsHistory(options);
}
