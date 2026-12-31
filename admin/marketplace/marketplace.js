import { getRuntimeConfig } from "../../js/config.js";
import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";

const config = getRuntimeConfig();
const supabase = getSupabaseClient();
const status = document.querySelector("#marketplace-admin-status");
const content = document.querySelector("#marketplace-admin-content");
const identity = document.querySelector("#marketplace-admin-identity");
const rows = document.querySelector("#marketplace-admin-rows");
const filter = document.querySelector("#marketplace-admin-status-filter");
const more = document.querySelector("#marketplace-admin-more");
const pageLabel = document.querySelector("#marketplace-admin-page");
let offset = 0;
let hasMore = false;
let busy = false;

function announce(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}
async function token() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
  return data.session.access_token;
}
async function requestCatalogue({ append = false } = {}) {
  if (busy) return;
  busy = true;
  more.disabled = true;
  announce("Loading the catalogue register…");
  try {
    const url = new URL("/functions/v1/admin-marketplace-catalogue", config.supabaseUrl);
    url.searchParams.set("status", filter.value);
    url.searchParams.set("limit", "25");
    url.searchParams.set("offset", String(offset));
    const response = await fetch(url.href, {
      headers: { Authorization: "Bearer " + await token(), Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload;
    try { payload = await response.json(); } catch { throw new Error("The catalogue service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.items)) {
      throw new Error(payload?.message || "The catalogue register could not be loaded.");
    }
    if (!append) rows.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const item of payload.data.items) {
      const tr = document.createElement("tr");
      const name = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent = item.name;
      const slug = document.createElement("small");
      slug.textContent = item.slug;
      name.append(strong, slug);
      const category = document.createElement("td"); category.textContent = item.category;
      const type = document.createElement("td"); type.textContent = item.type.replaceAll("_", " ");
      const state = document.createElement("td");
      const pill = document.createElement("span");
      pill.className = "marketplace-admin-state";
      pill.dataset.state = item.status;
      pill.textContent = item.status.replaceAll("_", " ");
      state.append(pill);
      const updated = document.createElement("td");
      updated.textContent = item.updated_at ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium" }).format(new Date(item.updated_at)) : "—";
      tr.append(name, category, type, state, updated);
      fragment.append(tr);
    }
    rows.append(fragment);
    offset += payload.data.items.length;
    hasMore = payload.data.page?.has_more === true;
    more.hidden = !hasMore;
    pageLabel.textContent = `${offset} of ${payload.data.page?.total ?? offset} product records`;
    content.hidden = false;
    announce(payload.data.items.length ? "Marketplace catalogue loaded." : "No product records match this filter.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "Marketplace access could not be verified.", "error");
    if (error?.status === 401 || error?.status === 403) {
      content.hidden = true;
    }
  } finally {
    busy = false;
    more.disabled = false;
  }
}
async function start() {
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data?.user) {
      globalThis.location.replace("/auth/login.html");
      return;
    }
    identity.textContent = data.user.email || "Authorised staff";
    await requestCatalogue();
  } catch (error) {
    announce(error instanceof Error ? error.message : "Your access could not be verified.", "error");
  }
}
filter.addEventListener("change", () => { offset = 0; requestCatalogue(); });
document.querySelector("#marketplace-admin-refresh").addEventListener("click", () => { offset = 0; requestCatalogue(); });
more.addEventListener("click", () => { if (hasMore) requestCatalogue({ append: true }); });
document.querySelector("#marketplace-admin-signout").addEventListener("click", async (event) => {
  event.currentTarget.disabled = true;
  try { const { error } = await signOut(); if (error) throw error; globalThis.location.replace("/auth/login.html"); }
  catch (error) { announce(error instanceof Error ? error.message : "Sign out failed.", "error"); event.currentTarget.disabled = false; }
});
start();
