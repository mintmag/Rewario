import { getRuntimeConfig } from "../../js/config.js";
import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";

const config = getRuntimeConfig();
const supabase = getSupabaseClient();
const status = document.querySelector("#store-listing-status");
const content = document.querySelector("#store-listing-content");
const storeForm = document.querySelector("#store-create-form");
const listingForm = document.querySelector("#listing-create-form");
const storeRows = document.querySelector("#store-rows");
const merchantSelect = document.querySelector("#store-merchant");
const stateSelect = document.querySelector("#store-state");
const citySelect = document.querySelector("#store-city");
const listingStore = document.querySelector("#listing-store");
const listingProduct = document.querySelector("#listing-product");
let data = { merchants: [], stores: [], listings: [], products: [], states: [], cities: [], capabilities: {} };
let busy = false;

function announce(message) { status.textContent = message; }
async function token() {
  const { data: sessionData, error } = await supabase.auth.getSession();
  if (error || !sessionData?.session?.access_token) throw new Error("Your secure admin session has expired. Sign in again.");
  return sessionData.session.access_token;
}
function uuid() {
  return crypto.randomUUID();
}
function option(select, value, label) {
  const item = document.createElement("option");
  item.value = value;
  item.textContent = label;
  select.append(item);
}
function statePill(value) {
  const span = document.createElement("span");
  span.className = "merchant-state";
  span.textContent = String(value || "unknown").replaceAll("_", " ");
  return span;
}
async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: "Bearer " + await token(), Accept: "application/json", ...(options.headers || {}) },
    cache: "no-store", credentials: "omit", redirect: "error",
  });
  let payload;
  try { payload = await response.json(); } catch { throw new Error("The merchant governance service returned an unreadable response."); }
  if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "The merchant governance request failed.");
  return payload.data;
}
function renderSelects() {
  merchantSelect.replaceChildren();
  option(merchantSelect, "", "Select verified merchant");
  for (const merchant of data.merchants) option(merchantSelect, merchant.id, merchant.public_display_name + " · " + merchant.merchant_reference);
  stateSelect.replaceChildren();
  option(stateSelect, "", "Select state");
  for (const state of data.states) option(stateSelect, state.id, state.name);
  listingStore.replaceChildren();
  option(listingStore, "", "Select active store");
  for (const store of data.stores.filter((item) => item.store_status === "active")) {
    const merchant = data.merchants.find((item) => item.id === store.merchant_id);
    option(listingStore, store.id, (merchant?.public_display_name || "Merchant") + " · " + store.store_name);
  }
  listingProduct.replaceChildren();
  option(listingProduct, "", "Select Rewario product");
  for (const product of data.products) option(listingProduct, product.id, product.product_name);
  storeForm.querySelector("button[type=submit]").disabled = !data.capabilities.store_create;
  listingForm.querySelector("button[type=submit]").disabled = !data.capabilities.listing_create;
}
async function loadCities(stateId) {
  citySelect.replaceChildren();
  option(citySelect, "", stateId ? "Loading cities…" : "Select state first");
  citySelect.disabled = true;
  if (!stateId) return;
  const url = new URL("/functions/v1/admin-merchant-store-listings", config.supabaseUrl);
  url.searchParams.set("stateId", stateId);
  const result = await request(url.href);
  citySelect.replaceChildren();
  option(citySelect, "", "Select city");
  for (const city of result.cities || []) option(citySelect, city.id, city.name);
  citySelect.disabled = false;
}
function button(label, action, id, kind = "store") {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "merchant-action";
  item.textContent = label;
  item.addEventListener("click", () => performReview(kind, id, action));
  return item;
}
function renderRows() {
  storeRows.replaceChildren();
  if (!data.stores.length) {
    const tr = document.createElement("tr"), td = document.createElement("td");
    td.colSpan = 5; td.textContent = "No registered stores yet. Stores appear here after an authorised operator submits one.";
    tr.append(td); storeRows.append(tr); return;
  }
  for (const store of data.stores) {
    const merchant = data.merchants.find((item) => item.id === store.merchant_id);
    const city = data.cities.find((item) => item.id === store.city_id);
    const state = city ? data.states.find((item) => item.id === city.state_id) : null;
    const listings = data.listings.filter((item) => item.store_id === store.id);
    const tr = document.createElement("tr");
    const merchantCell = document.createElement("td");
    const strong = document.createElement("strong"); strong.textContent = merchant?.public_display_name || "Merchant";
    const small = document.createElement("small"); small.textContent = store.store_name + " · " + store.store_reference;
    merchantCell.append(strong, small);
    const location = document.createElement("td");
    location.textContent = [store.address_line_1, store.address_line_2, city?.name, state?.name].filter(Boolean).join(", ");
    const storeStatus = document.createElement("td"); storeStatus.append(statePill(store.store_status));
    const listingCell = document.createElement("td");
    for (const listing of listings) {
      const product = data.products.find((item) => item.id === listing.product_id);
      const line = document.createElement("div");
      const name = document.createElement("strong"); name.textContent = product?.product_name || listing.listing_reference;
      const detail = document.createElement("small");
      detail.textContent = "₦" + (Number(listing.retail_price_minor) / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 }) +
        " · " + String(listing.availability_status).replaceAll("_", " ") + " · " + String(listing.listing_status).replaceAll("_", " ");
      line.append(name, detail);
      const controls = document.createElement("div");
      if (data.capabilities.listing_review) {
        if (listing.listing_status === "under_review" || listing.listing_status === "published") controls.append(button("Publish", "publish", listing.id, "listing"));
        if (listing.listing_status === "under_review") controls.append(button("Reject", "reject", listing.id, "listing"));
        if (listing.listing_status === "published" || listing.listing_status === "under_review") controls.append(button("Suspend", "suspend", listing.id, "listing"));
        if (listing.listing_status !== "archived") controls.append(button("Archive", "archive", listing.id, "listing"));
      }
      line.append(controls); listingCell.append(line);
    }
    if (!listings.length) listingCell.textContent = "No listings";
    const actions = document.createElement("td");
    if (data.capabilities.store_review) {
      if (["pending", "inactive", "suspended"].includes(store.store_status)) actions.append(button("Approve / activate", "activate", store.id));
      if (store.store_status === "active" || store.store_status === "pending") actions.append(button("Suspend", "suspend", store.id));
      if (store.store_status !== "closed") actions.append(button("Close", "close", store.id));
      if (store.store_status === "pending") actions.append(button("Reject", "reject", store.id));
    }
    tr.append(merchantCell, location, storeStatus, listingCell, actions);
    storeRows.append(tr);
  }
}
async function load() {
  if (busy) return;
  busy = true; announce("Loading merchant stores and retail listings…");
  try {
    const result = await request(new URL("/functions/v1/admin-merchant-store-listings", config.supabaseUrl).href);
    data = { ...data, ...result };
    renderSelects(); renderRows();
    content.hidden = false;
    announce("Store and listing governance records loaded.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "The workspace could not be loaded.");
  } finally { busy = false; }
}
async function post(action, payload, idempotency = false) {
  const headers = { "Content-Type": "application/json" };
  if (idempotency) headers["Idempotency-Key"] = uuid();
  const result = await request(new URL("/functions/v1/admin-merchant-store-listings", config.supabaseUrl).href, {
    method: "POST", headers, body: JSON.stringify({ action, ...payload }),
  });
  return result;
}
async function performReview(kind, id, decision) {
  let note = "";
  if (decision !== "activate" && decision !== "publish") {
    note = window.prompt("Enter the review reason (at least 10 characters):") || "";
    if (note.trim().length < 10) return;
  }
  try {
    announce("Submitting audited review decision…");
    await post(kind === "store" ? "store_review" : "listing_review",
      kind === "store" ? { storeId: id, decision, note } : { listingId: id, decision, note });
    await load();
  } catch (error) { announce(error instanceof Error ? error.message : "The review action failed."); }
}
storeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = storeForm.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    await post("store_create", {
      merchantId: merchantSelect.value, storeReference: document.querySelector("#store-reference").value,
      storeName: document.querySelector("#store-name").value, addressLine1: document.querySelector("#store-address1").value,
      addressLine2: document.querySelector("#store-address2").value, cityId: citySelect.value,
      postalCode: document.querySelector("#store-postal").value, publicPhone: document.querySelector("#store-phone").value,
    }, true);
    document.querySelector("#store-create-result").textContent = "Store submitted for independent approval.";
    storeForm.reset(); await loadCities(""); await load();
  } catch (error) { document.querySelector("#store-create-result").textContent = error instanceof Error ? error.message : "Store registration failed."; }
  finally { submit.disabled = !data.capabilities.store_create; }
});
listingForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = listingForm.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    const priceNaira = Number(document.querySelector("#listing-price").value);
    const modes = [...listingForm.querySelectorAll('input[name="fulfilment"]:checked')].map((item) => item.value);
    if (!Number.isFinite(priceNaira) || priceNaira <= 0 || Math.round(priceNaira * 100) <= 0 || !modes.length) throw new Error("Enter a valid price and at least one fulfilment method.");
    await post("listing_create", {
      storeId: listingStore.value, productId: listingProduct.value, retailPriceMinor: Math.round(priceNaira * 100),
      availabilityStatus: document.querySelector("#listing-availability").value,
      fulfilmentModes: modes, giftOrderSupported: document.querySelector("#listing-gift").checked,
    }, true);
    document.querySelector("#listing-create-result").textContent = "Listing submitted for approval.";
    listingForm.reset(); await load();
  } catch (error) { document.querySelector("#listing-create-result").textContent = error instanceof Error ? error.message : "Listing creation failed."; }
  finally { submit.disabled = !data.capabilities.listing_create; }
});
stateSelect.addEventListener("change", () => loadCities(stateSelect.value).catch((error) => announce(error.message)));
document.querySelector("#store-listing-refresh").addEventListener("click", load);
document.querySelector("#admin-sign-out")?.addEventListener("click", async () => { await signOut(); window.location.href = "/login.html"; });
await load();
