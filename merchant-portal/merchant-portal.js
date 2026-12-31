import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

const config = getRuntimeConfig(), supabase = getSupabaseClient();
const status = document.querySelector("#portal-status");
const authRequired = document.querySelector("#portal-auth-required");
const workspace = document.querySelector("#portal-workspace");
const merchantSelect = document.querySelector("#portal-merchant-select");
const teamPanel = document.querySelector("#portal-team-panel");
const inviteForm = document.querySelector("#portal-invite-form");
const inviteStatus = document.querySelector("#portal-invite-status");
const tokenPanel = document.querySelector("#portal-invite-token-panel");
const tokenInput = document.querySelector("#portal-invite-token");
let accessToken = "", memberships = [], merchants = [], currentMembership = null, currentMerchant = null, currentWorkspace = null, teamData = null, submissionOptions = null;
let storeCreateKey = "", storeCreateFingerprint = "", listingCreateKey = "", listingCreateFingerprint = "";

function announce(message) { status.textContent = message; }
async function getToken() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
  return data.session.access_token;
}
async function api(path, options = {}) {
  const response = await fetch(new URL(path, config.supabaseUrl), {
    ...options,
    headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json", ...(options.headers || {}) },
    cache: "no-store", credentials: "omit", redirect: "error",
  });
  let payload; try { payload = await response.json(); } catch { throw new Error("The merchant portal returned an unreadable response."); }
  if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "The merchant portal request failed.");
  return payload.data;
}
function option(select, value, label) {
  const item = document.createElement("option"); item.value = value; item.textContent = label; select.append(item);
}
function stat(label, value) {
  const box = document.createElement("div"); box.className = "merchant-portal-stat";
  const strong = document.createElement("strong"); strong.textContent = String(value);
  const span = document.createElement("span"); span.textContent = label;
  box.append(strong, span); return box;
}
function renderMembershipOptions() {
  merchantSelect.replaceChildren();
  for (const item of memberships) {
    const merchant = merchants.find((entry) => entry.id === item.merchant_id);
    option(merchantSelect, item.merchant_id, merchant?.public_display_name || "Merchant account");
  }
}
async function loadAccounts() {
  announce("Loading your merchant memberships…");
  const result = await api("/functions/v1/merchant-portal-access");
  memberships = result.memberships || []; merchants = result.merchants || [];
  if (!memberships.length) {
    workspace.hidden = true;
    announce("No active merchant portal membership was found. Ask Rewario or your merchant owner for an invitation.");
    return;
  }
  renderMembershipOptions();
  workspace.hidden = false;
  const selected = new URLSearchParams(location.search).get("merchantId");
  merchantSelect.value = memberships.some((item) => item.merchant_id === selected) ? selected : memberships[0].merchant_id;
  await loadMerchant(merchantSelect.value);
}
function renderCollectionOrders(orders) {
  const host = document.querySelector("#portal-collection-orders");
  host.replaceChildren();
  if (!Array.isArray(orders) || orders.length === 0) {
    host.textContent = "No digital gift product collection orders are waiting for your merchant account.";
    return;
  }
  for (const order of orders) {
    const card = document.createElement("article"); card.className = "merchant-portal-store";
    const title = document.createElement("strong");
    title.textContent = order.product?.product_name || "Rewario gift product";
    const details = document.createElement("p");
    details.textContent = [
      order.store?.store_name,
      order.store?.address_line_1,
      order.gift?.recipient_name ? "Recipient: " + order.gift.recipient_name : "",
      order.gift?.gift_reference ? "Gift: " + order.gift.gift_reference : "",
      order.currency_code + " " + (Number(order.total_price_minor) / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 }),
      "Status: " + String(order.status).replaceAll("_", " "),
    ].filter(Boolean).join(" · ");
    card.append(title, details);
    const actions = document.createElement("div"); actions.className = "merchant-portal-order-actions";
    const addAction = (label, action) => {
      const button = document.createElement("button");
      button.type = "button"; button.className = "merchant-portal-secondary"; button.textContent = label;
      button.addEventListener("click", () => processCollectionOrder(order, action, button));
      actions.append(button);
    };
    if (order.status === "awaiting_merchant_confirmation") {
      addAction("Accept order", "accept");
      addAction("Decline order", "decline");
    } else if (order.status === "confirmed") {
      addAction("Mark ready for collection", "mark_ready");
    } else if (order.status === "ready_for_collection") {
      addAction("Verify code and complete collection", "collect");
    } else if (order.status === "merchant_attention_required") {
      const note = document.createElement("p"); note.className = "merchant-portal-status";
      note.textContent = "This order needs Rewario review. Do not promise collection until it is resolved.";
      actions.append(note);
    } else if (order.status === "refund_pending") {
      const note = document.createElement("p"); note.className = "merchant-portal-status";
      note.textContent = "This order is in the refund-review queue. No collection is permitted.";
      actions.append(note);
    }
    if (actions.childElementCount) card.append(actions);
    host.append(card);
  }
}

async function loadCollectionOrders() {
  const panel = document.querySelector("#portal-collection-panel");
  const message = document.querySelector("#portal-collection-status");
  if (!panel || !currentMerchant) return;
  panel.hidden = !["merchant_owner","merchant_admin","store_manager"].includes(String(currentMembership?.member_role));
  if (panel.hidden) return;
  message.textContent = "Loading collection orders…";
  try {
    const result = await api("/functions/v1/merchant-gift-collection-orders?merchantId=" + encodeURIComponent(currentMerchant.id));
    renderCollectionOrders(result.orders || []);
    message.textContent = "Only confirmed, paid Rewario product gifts appear here. Collection orders are recorded against this merchant account.";
  } catch (error) {
    message.textContent = error instanceof Error ? error.message : "Collection orders could not be loaded.";
  }
}

async function processCollectionOrder(order, action, button) {
  let note = "", collectionCode = "";
  if (action === "decline") {
    note = globalThis.prompt("Enter the reason this store cannot fulfil the order:")?.trim() || "";
    if (note.length < 5) {
      document.querySelector("#portal-collection-status").textContent = "A clear decline reason of at least five characters is required.";
      return;
    }
  }
  if (action === "collect") {
    collectionCode = globalThis.prompt("Enter the recipient's eight-digit one-time collection code:")?.trim() || "";
    if (!/^\\d{8}$/.test(collectionCode)) {
      document.querySelector("#portal-collection-status").textContent = "Enter the eight-digit code shown by the recipient.";
      return;
    }
  }
  button.disabled = true;
  try {
    await api("/functions/v1/merchant-gift-collection-orders", {
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({merchantId:currentMerchant.id,orderId:order.id,action,note,collectionCode}),
    });
    document.querySelector("#portal-collection-status").textContent = action === "decline"
      ? "The order has been declined and moved to the refund-review queue."
      : action === "collect"
        ? "Collection verified. The order is complete."
        : action === "mark_ready"
          ? "The order is now ready for recipient collection."
          : "The order has been accepted.";
    await loadCollectionOrders();
  } catch (error) {
    document.querySelector("#portal-collection-status").textContent = error instanceof Error ? error.message : "The collection action could not be completed.";
  } finally { button.disabled = false; }
}

async function loadMerchant(merchantId) {
  announce("Loading merchant workspace…");
  const result = await api("/functions/v1/merchant-portal-access?merchantId=" + encodeURIComponent(merchantId));
  currentMembership = result.membership; currentMerchant = result.merchant; currentWorkspace = result;
  document.querySelector("#portal-merchant-name").textContent = currentMerchant.public_display_name;
  document.querySelector("#portal-merchant-reference").textContent = currentMerchant.merchant_reference;
  document.querySelector("#portal-member-role").textContent = "Your access: " + String(currentMembership.member_role).replaceAll("_", " ") + " · " + currentMembership.member_email;
  const stats = document.querySelector("#portal-stats"); stats.replaceChildren(
    stat("Registered stores", result.stores.length),
    stat("Product listings", result.listings.length),
    stat("Published listings", result.listings.filter((item) => item.listing_status === "published").length),
  );
  const cityMap = new Map((result.cities || []).map((item) => [item.id, item.name]));
  const stores = document.querySelector("#portal-stores"); stores.replaceChildren();
  for (const store of result.stores) {
    const card = document.createElement("article"); card.className = "merchant-portal-store";
    const title = document.createElement("strong"); title.textContent = store.store_name + " · " + store.store_reference;
    const address = document.createElement("small");
    address.textContent = [store.address_line_1, store.address_line_2, cityMap.get(store.city_id), store.public_phone].filter(Boolean).join(", ") +
      " · " + String(store.store_status).replaceAll("_", " ");
    card.append(title, address); stores.append(card);
  }
  if (!result.stores.length) stores.textContent = "No store locations have been registered for this merchant yet.";
  const productMap = new Map((result.products || []).map((item) => [item.id, item.product_name]));
  const storeMap = new Map(result.stores.map((item) => [item.id, item.store_name]));
  const listingRows = document.querySelector("#portal-listings"); listingRows.replaceChildren();
  for (const listing of result.listings) {
    const tr = document.createElement("tr");
    const product = document.createElement("td"); product.textContent = productMap.get(listing.product_id) || listing.listing_reference;
    const store = document.createElement("td"); store.textContent = storeMap.get(listing.store_id) || "—";
    const price = document.createElement("td");
    price.textContent = listing.currency_code + " " + (Number(listing.retail_price_minor) / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 });
    const availability = document.createElement("td"); availability.textContent = String(listing.availability_status).replaceAll("_", " ");
    const state = document.createElement("td"); state.textContent = String(listing.listing_status).replaceAll("_", " ");
    tr.append(product, store, price, availability, state); listingRows.append(tr);
  }
  if (!result.listings.length) {
    const tr = document.createElement("tr"), td = document.createElement("td");
    td.colSpan = 5; td.textContent = "No retail product listings have been created for this merchant.";
    tr.append(td); listingRows.append(tr);
  }
  teamPanel.hidden = !result.capabilities?.manageTeam;
  if (result.capabilities?.manageTeam) await loadTeam();
  await loadSubmissionOptions();
  await loadCollectionOrders();
  announce("Merchant workspace loaded. Your store and listing submissions remain subject to Rewario review; merchant accounts cannot approve or publish their own records.");
}
function fillSelect(select, entries, placeholder, valueField = "id", labelField = "name") {
  select.replaceChildren();
  option(select, "", placeholder);
  for (const item of entries || []) option(select, item[valueField], item[labelField]);
}
function fillFulfilment(modes) {
  document.querySelectorAll('input[name="portal-fulfilment"]').forEach((item) => { item.checked = modes.includes(item.value); });
}
async function loadStoreCities(stateId, selectedCityId = "") {
  const citySelect = document.querySelector("#portal-store-city");
  citySelect.replaceChildren(); option(citySelect, "", stateId ? "Loading cities…" : "Select state first");
  citySelect.disabled = true;
  if (!stateId) return;
  const result = await api("/functions/v1/merchant-portal-submissions?merchantId=" + encodeURIComponent(currentMerchant.id) + "&stateId=" + encodeURIComponent(stateId));
  citySelect.replaceChildren(); option(citySelect, "", "Select city");
  for (const city of result.cities || []) option(citySelect, city.id, city.name);
  citySelect.value = selectedCityId || "";
  citySelect.disabled = false;
}
async function loadSubmissionOptions() {
  const result = await api("/functions/v1/merchant-portal-submissions?merchantId=" + encodeURIComponent(currentMerchant.id));
  submissionOptions = result;
  const storePanel = document.querySelector("#portal-store-management");
  const listingPanel = document.querySelector("#portal-listing-management");
  storePanel.hidden = !result.capabilities?.manageStores;
  listingPanel.hidden = !result.capabilities?.manageListings;
  if (result.capabilities?.manageStores) {
    fillSelect(document.querySelector("#portal-store-state"), result.states, "Select state");
    const storeEdit = document.querySelector("#portal-store-edit");
    storeEdit.replaceChildren(); option(storeEdit, "", "Register a new store");
    for (const store of currentWorkspace.stores.filter((item) => !["closed", "suspended"].includes(item.store_status))) {
      option(storeEdit, store.id, store.store_name + " · " + store.store_reference + " · " + store.store_status);
    }
    await loadStoreCities("");
  }
  if (result.capabilities?.manageListings) {
    fillSelect(document.querySelector("#portal-listing-product"), result.products, "Select Rewario Marketplace product", "id", "product_name");
    const activeStores = currentWorkspace.stores.filter((item) => item.store_status === "active");
    fillSelect(document.querySelector("#portal-listing-store"), activeStores, "Select active store", "id", "store_name");
    const listingEdit = document.querySelector("#portal-listing-edit");
    listingEdit.replaceChildren(); option(listingEdit, "", "Create a new listing");
    const activeStoreIds = new Set(activeStores.map((item) => item.id));
    const eligibleProductIds = new Set((result.products || []).map((item) => item.id));
    for (const listing of currentWorkspace.listings.filter((item) => activeStoreIds.has(item.store_id) && eligibleProductIds.has(item.product_id) && !["archived", "suspended"].includes(item.listing_status))) {
      const product = currentWorkspace.products.find((item) => item.id === listing.product_id);
      option(listingEdit, listing.id, (product?.product_name || listing.listing_reference) + " · " + listing.listing_status);
    }
  }
}
function resetStoreEditor() {
  const form = document.querySelector("#portal-store-form");
  form.reset();
  const reference = document.querySelector("#portal-store-reference");
  reference.disabled = false; reference.required = true;
  document.querySelector("#portal-store-result").textContent = "";
  void loadStoreCities("");
}
async function selectStoreForEdit(storeId) {
  const reference = document.querySelector("#portal-store-reference");
  if (!storeId) { resetStoreEditor(); return; }
  const store = currentWorkspace.stores.find((item) => item.id === storeId);
  if (!store) return;
  reference.value = store.store_reference; reference.disabled = true; reference.required = false;
  document.querySelector("#portal-store-name").value = store.store_name || "";
  document.querySelector("#portal-store-address1").value = store.address_line_1 || "";
  document.querySelector("#portal-store-address2").value = store.address_line_2 || "";
  document.querySelector("#portal-store-postal").value = store.postal_code || "";
  document.querySelector("#portal-store-phone").value = store.public_phone || "";
  const city = currentWorkspace.cities.find((item) => item.id === store.city_id);
  document.querySelector("#portal-store-state").value = city?.state_id || "";
  await loadStoreCities(city?.state_id || "", store.city_id);
  document.querySelector("#portal-store-result").textContent = "Editing an existing store. Saving returns it to Rewario review.";
}
function resetListingEditor() {
  const form = document.querySelector("#portal-listing-form");
  form.reset();
  document.querySelector("#portal-listing-store").disabled = false;
  document.querySelector("#portal-listing-product").disabled = false;
  document.querySelector("#portal-listing-result").textContent = "";
  document.querySelector("#portal-listing-gift").disabled = false;
}
function selectListingForEdit(listingId) {
  if (!listingId) { resetListingEditor(); return; }
  const listing = currentWorkspace.listings.find((item) => item.id === listingId);
  if (!listing) return;
  document.querySelector("#portal-listing-store").value = listing.store_id;
  document.querySelector("#portal-listing-store").disabled = true;
  document.querySelector("#portal-listing-product").value = listing.product_id;
  document.querySelector("#portal-listing-product").disabled = true;
  document.querySelector("#portal-listing-price").value = (Number(listing.retail_price_minor) / 100).toFixed(2);
  document.querySelector("#portal-listing-availability").value = listing.availability_status;
  fillFulfilment(listing.fulfilment_modes || []);
  const product = (submissionOptions?.products || []).find((item) => item.id === listing.product_id);
  document.querySelector("#portal-listing-gift").checked = listing.gift_order_supported === true && product?.is_gift_eligible === true;
  document.querySelector("#portal-listing-gift").disabled = !product?.is_gift_eligible;
  document.querySelector("#portal-listing-result").textContent = "Editing an existing listing. Saving returns it to Rewario review.";
}
async function submitMerchantChange(action, payload, idempotent = false, fingerprint = "") {
  const headers = { "Content-Type": "application/json" };
  if (idempotent) {
    if (action === "store_create") {
      if (fingerprint !== storeCreateFingerprint) { storeCreateFingerprint = fingerprint; storeCreateKey = crypto.randomUUID(); }
      headers["Idempotency-Key"] = storeCreateKey;
    } else {
      if (fingerprint !== listingCreateFingerprint) { listingCreateFingerprint = fingerprint; listingCreateKey = crypto.randomUUID(); }
      headers["Idempotency-Key"] = listingCreateKey;
    }
  }
  return await api("/functions/v1/merchant-portal-submissions", {
    method: "POST", headers, body: JSON.stringify({ action, merchantId: currentMerchant.id, ...payload }),
  });
}

function renderTeam() {
  const role = currentMembership.member_role;
  const roleSelect = document.querySelector("#portal-invite-role"); roleSelect.replaceChildren();
  const allowed = role === "merchant_owner"
    ? ["merchant_admin", "catalog_manager", "store_manager", "viewer"]
    : ["catalog_manager", "store_manager", "viewer"];
  for (const item of allowed) option(roleSelect, item, item.replaceAll("_", " "));
  document.querySelector("#portal-members").replaceChildren();
  for (const member of teamData.memberships || []) {
    const row = document.createElement("div"); row.className = "merchant-portal-team-item";
    const details = document.createElement("div"), name = document.createElement("strong"), small = document.createElement("small");
    name.textContent = member.member_email; small.textContent = String(member.member_role).replaceAll("_", " ") + " · " + member.membership_status;
    details.append(name, small); row.append(details); document.querySelector("#portal-members").append(row);
  }
  if (!teamData.memberships?.length) document.querySelector("#portal-members").textContent = "No team members are listed.";
  document.querySelector("#portal-invitations").replaceChildren();
  for (const invitation of teamData.invitations || []) {
    const row = document.createElement("div"); row.className = "merchant-portal-team-item";
    const details = document.createElement("div"), name = document.createElement("strong"), small = document.createElement("small");
    const state = invitation.invitation_status === "pending" && Date.parse(invitation.expires_at) <= Date.now() ? "expired" : invitation.invitation_status;
    name.textContent = invitation.target_email; small.textContent = invitation.member_role.replaceAll("_", " ") + " · " + state + " · Expires " + new Date(invitation.expires_at).toLocaleString();
    details.append(name, small); row.append(details);
    const canRevokeInvitation = teamData.capabilities?.revoke &&
      (currentMembership.member_role === "merchant_owner" ||
        (currentMembership.member_role === "merchant_admin" && !["merchant_owner", "merchant_admin"].includes(invitation.member_role)));
    if (state === "pending" && canRevokeInvitation) {
      const revoke = document.createElement("button"); revoke.type = "button"; revoke.textContent = "Revoke";
      revoke.addEventListener("click", async () => {
        if (!confirm("Revoke this pending invitation?")) return;
        try {
          await api("/functions/v1/admin-merchant-memberships", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "revoke_invitation", invitationId: invitation.id }) });
          await loadTeam();
        } catch (error) { inviteStatus.textContent = error.message || "The invitation could not be revoked."; }
      });
      row.append(revoke);
    }
    document.querySelector("#portal-invitations").append(row);
  }
  if (!teamData.invitations?.length) document.querySelector("#portal-invitations").textContent = "No invitations have been created.";
}
async function loadTeam() {
  teamData = await api("/functions/v1/admin-merchant-memberships?merchantId=" + encodeURIComponent(currentMerchant.id));
  renderTeam();
}
document.querySelector("#portal-store-edit").addEventListener("change", (event) => {
  selectStoreForEdit(event.target.value).catch((error) => { document.querySelector("#portal-store-result").textContent = error.message; });
});
document.querySelector("#portal-store-state").addEventListener("change", (event) => {
  loadStoreCities(event.target.value).catch((error) => { document.querySelector("#portal-store-result").textContent = error.message; });
});
document.querySelector("#portal-listing-edit").addEventListener("change", (event) => selectListingForEdit(event.target.value));
document.querySelector("#portal-listing-product").addEventListener("change", (event) => {
  const product = (submissionOptions?.products || []).find((item) => item.id === event.target.value);
  const gift = document.querySelector("#portal-listing-gift");
  if (!product?.is_gift_eligible) gift.checked = false;
  gift.disabled = !product?.is_gift_eligible;
});

document.querySelector("#portal-store-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, submit = form.querySelector("button[type=submit]");
  const storeId = document.querySelector("#portal-store-edit").value;
  const payload = {
    storeReference: document.querySelector("#portal-store-reference").value.trim(),
    storeName: document.querySelector("#portal-store-name").value,
    addressLine1: document.querySelector("#portal-store-address1").value,
    addressLine2: document.querySelector("#portal-store-address2").value,
    cityId: document.querySelector("#portal-store-city").value,
    postalCode: document.querySelector("#portal-store-postal").value,
    publicPhone: document.querySelector("#portal-store-phone").value,
  };
  const action = storeId ? "store_update" : "store_create";
  if (storeId) payload.storeId = storeId;
  if (storeId) payload.expectedUpdatedAt = currentWorkspace.stores.find((item) => item.id === storeId)?.updated_at;
  const fingerprint = JSON.stringify(payload);
  submit.disabled = true;
  try {
    await submitMerchantChange(action, payload, !storeId, fingerprint);
    storeCreateKey = ""; storeCreateFingerprint = "";
    document.querySelector("#portal-store-result").textContent = storeId
      ? "Store changes submitted. The store and affected listings are pending Rewario review."
      : "New store submitted. It remains pending until Rewario approves it.";
    await loadMerchant(currentMerchant.id);
    document.querySelector("#portal-store-edit").value = "";
    resetStoreEditor();
  } catch (error) {
    document.querySelector("#portal-store-result").textContent = error instanceof Error ? error.message : "Store submission failed.";
  } finally { submit.disabled = false; }
});

document.querySelector("#portal-listing-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, submit = form.querySelector("button[type=submit]");
  const listingId = document.querySelector("#portal-listing-edit").value;
  const priceNaira = Number(document.querySelector("#portal-listing-price").value);
  const modes = [...form.querySelectorAll('input[name="portal-fulfilment"]:checked')].map((item) => item.value);
  if (!Number.isFinite(priceNaira) || priceNaira <= 0 || !modes.length) {
    document.querySelector("#portal-listing-result").textContent = "Enter a valid retail price and at least one fulfilment option."; return;
  }
  const payload = {
    storeId: document.querySelector("#portal-listing-store").value,
    productId: document.querySelector("#portal-listing-product").value,
    retailPriceMinor: Math.round(priceNaira * 100),
    availabilityStatus: document.querySelector("#portal-listing-availability").value,
    fulfilmentModes: modes,
    giftOrderSupported: document.querySelector("#portal-listing-gift").checked,
  };
  const action = listingId ? "listing_update" : "listing_create";
  if (listingId) {
    payload.listingId = listingId;
    payload.expectedUpdatedAt = currentWorkspace.listings.find((item) => item.id === listingId)?.updated_at;
    delete payload.storeId; delete payload.productId;
  }
  const fingerprint = JSON.stringify(payload);
  submit.disabled = true;
  try {
    await submitMerchantChange(action, payload, !listingId, fingerprint);
    listingCreateKey = ""; listingCreateFingerprint = "";
    document.querySelector("#portal-listing-result").textContent = listingId
      ? "Listing changes submitted. The listing is now under Rewario review."
      : "New listing submitted. It will not appear publicly until Rewario approves it.";
    await loadMerchant(currentMerchant.id);
    document.querySelector("#portal-listing-edit").value = "";
    resetListingEditor();
  } catch (error) {
    document.querySelector("#portal-listing-result").textContent = error instanceof Error ? error.message : "Listing submission failed.";
  } finally { submit.disabled = false; }
});

inviteForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = inviteForm.querySelector("button[type=submit]"); submit.disabled = true;
  try {
    const result = await api("/functions/v1/admin-merchant-memberships", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create_invitation", merchantId: currentMerchant.id, email: document.querySelector("#portal-invite-email").value, role: document.querySelector("#portal-invite-role").value }),
    });
    tokenInput.value = result.invitationToken;
    tokenPanel.hidden = false;
    inviteStatus.textContent = result.delivery;
    document.querySelector("#portal-invite-email").value = "";
    await loadTeam();
  } catch (error) { inviteStatus.textContent = error instanceof Error ? error.message : "The invitation could not be created."; }
  finally { submit.disabled = false; }
});
document.querySelector("#portal-invite-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(tokenInput.value); inviteStatus.textContent = "Invitation token copied. Send it only to the intended team member."; }
  catch { tokenInput.focus(); tokenInput.select(); inviteStatus.textContent = "Select and copy the invitation token manually."; }
});
document.querySelector("#portal-invite-token-close").addEventListener("click", () => { tokenInput.value = ""; tokenPanel.hidden = true; });
document.querySelector("#portal-team-refresh").addEventListener("click", () => loadTeam().catch((error) => { inviteStatus.textContent = error.message; }));
merchantSelect.addEventListener("change", () => loadMerchant(merchantSelect.value).catch((error) => announce(error.message)));
document.querySelector("#portal-sign-out").addEventListener("click", async () => { await signOut(); globalThis.location.replace("/auth/login.html"); });
async function start() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.user) {
    authRequired.hidden = false; announce("Sign in with your Rewario account to access merchant services."); return;
  }
  document.querySelector("#portal-sign-out").hidden = false;
  try { await loadAccounts(); }
  catch (error) { announce(error instanceof Error ? error.message : "Merchant access could not be loaded."); }
}
await start();
