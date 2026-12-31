import { SentGiftsHistory } from "./sent-gifts.js";

class TestElement {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.className = "";
    this.textContent = "";
  }
  setAttribute(name, value) { this.attributes[name] = value; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  addEventListener(name, callback) { this.listeners[name] = callback; }
}

async function withDocument(run) {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new TestElement(tag) };
  try { return await run(); }
  finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}

function historyWith(gifts, request) {
  const history = Object.create(SentGiftsHistory.prototype);
  Object.assign(history, {
    root: new TestElement("root"),
    supabase: {},
    supabaseUrl: "https://example.supabase.co",
    fetchImpl: () => {},
    statusFilter: "",
    offset: 20,
    hasMore: true,
    loading: false,
    gifts,
    message: "",
    request,
  });
  return history;
}

Deno.test("manual refresh preserves the last successful page when the request fails", async () => {
  await withDocument(async () => {
    const existing = [{ gift_reference: "RW-OLD" }];
    const history = historyWith(existing, async () => { throw new Error("Temporary network failure."); });
    await history.load(true, { preserveOnError: true });
    if (history.gifts !== existing) throw new Error("The previous gift records were not preserved.");
    if (history.offset !== 20 || history.hasMore !== true) throw new Error("Pagination state was not restored.");
    if (history.message !== "Temporary network failure.") throw new Error("The refresh error was not shown.");
    if (history.loading) throw new Error("Loading state was not cleared.");
  });
});

Deno.test("successful manual refresh replaces the previous page and resets pagination", async () => {
  await withDocument(async () => {
    const history = historyWith([{ gift_reference: "RW-OLD" }], async () => ({
      gifts: [{ gift_reference: "RW-NEW" }],
      pagination: { has_more: false, next_offset: 1 },
    }));
    await history.load(true, { preserveOnError: true });
    if (history.gifts.length !== 1 || history.gifts[0].gift_reference !== "RW-NEW") throw new Error("The latest server page did not replace the old page.");
    if (history.offset !== 1 || history.hasMore !== false) throw new Error("The latest pagination state was not applied.");
    if (history.message !== "") throw new Error("A successful refresh left an error message.");
  });
});

Deno.test("a failed status-filter change does not restore records from the previous category", async () => {
  await withDocument(async () => {
    const history = historyWith([{ gift_reference: "RW-OLD" }], async () => { throw new Error("Category unavailable."); });
    await history.load(true);
    if (history.gifts.length !== 0) throw new Error("Records from the previous category leaked into the new filter.");
    if (history.offset !== 0 || history.hasMore !== false) throw new Error("The failed category request restored stale pagination.");
  });
});
