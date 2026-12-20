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
let accessToken = "", memberships = [], merchants = [], currentMembership = null, currentMerchant = null, teamData = null;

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
async function loadMerchant(merchantId) {
  announce("Loading merchant workspace…");
  const result = await api("/functions/v1/merchant-portal-access?merchantId=" + encodeURIComponent(merchantId));
  currentMembership = result.membership; currentMerchant = result.merchant;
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
  announce("Merchant workspace loaded. Changes to stores and listings are currently managed through Rewario review.");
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
