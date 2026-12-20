import { getRuntimeConfig } from "../../js/config.js";
import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";
const config = getRuntimeConfig(), supabase = getSupabaseClient();
const status = document.querySelector("#merchant-status"), content = document.querySelector("#merchant-content");
const onboardingPanel = document.querySelector("#merchant-onboarding-panel");
const identity = document.querySelector("#merchant-identity"), rows = document.querySelector("#merchant-rows");
const filter = document.querySelector("#merchant-filter"), search = document.querySelector("#merchant-search");
const more = document.querySelector("#merchant-more"), pageLabel = document.querySelector("#merchant-page");
let offset = 0, hasMore = false, busy = false, searchTimer, onboardingRequestKey = null, onboardingPayloadFingerprint = "";
function announce(message, kind = "info") { status.textContent = message; status.dataset.kind = kind; status.hidden = !message; }
async function getToken() { const { data, error } = await supabase.auth.getSession(); if (error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again."); return data.session.access_token; }
function cell(value) { const td = document.createElement("td"); td.textContent = value ?? "—"; return td; }
function statusPill(value) { const td = document.createElement("td"), span = document.createElement("span"); span.className = "merchant-state"; span.dataset.state = value; span.textContent = String(value || "unknown").replaceAll("_", " "); td.append(span); return td; }
async function load(append = false) {
  if (busy) return; busy = true; more.disabled = true; announce("Loading merchant governance records…");
  try {
    const url = new URL("/functions/v1/admin-merchant-governance", config.supabaseUrl);
    url.searchParams.set("verification", filter.value); url.searchParams.set("q", search.value.trim()); url.searchParams.set("limit", "25"); url.searchParams.set("offset", String(offset));
    const response = await fetch(url.href, { headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" }, cache: "no-store", credentials: "omit", redirect: "error" });
    let payload; try { payload = await response.json(); } catch { throw new Error("The merchant register returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.items)) throw new Error(payload?.message || "Merchant governance could not be loaded.");
    if (!append) rows.replaceChildren(); const fragment = document.createDocumentFragment();
    for (const item of payload.data.items) {
      const tr = document.createElement("tr"), merchant = document.createElement("td");
      const strong = document.createElement("strong"), small = document.createElement("small");
      strong.textContent = item.display_name; small.textContent = item.legal_name + " · " + item.reference; merchant.append(strong, small);
      const stores = item.stores || {}, listings = item.listings || {};
      tr.append(merchant, statusPill(item.verification_status), statusPill(item.agreement_status), statusPill(item.merchant_status));
      tr.append(cell(String(stores.active || 0) + " active / " + String(stores.total || 0) + " total · " + String(stores.pending || 0) + " pending"));
      tr.append(cell(String(listings.published || 0) + " published / " + String(listings.total || 0) + " total · " + String(listings.under_review || 0) + " in review"));
      fragment.append(tr);
    }
    rows.append(fragment); offset += payload.data.items.length; hasMore = payload.data.page?.has_more === true; more.hidden = !hasMore;
    onboardingPanel.hidden = false;
    pageLabel.textContent = offset + " of " + (payload.data.page?.total ?? offset) + " merchant records"; content.hidden = false;
    announce(payload.data.items.length ? "Merchant governance register loaded." : "No merchants match this filter.");
  } catch (error) { announce(error instanceof Error ? error.message : "Merchant access could not be verified.", "error"); if (error?.status === 401 || error?.status === 403) { content.hidden = true; onboardingPanel.hidden = true; } }
  finally { busy = false; more.disabled = false; }
}
async function start() { try { const { data, error } = await supabase.auth.getUser(); if (error || !data?.user) { globalThis.location.replace("/auth/login.html"); return; } identity.textContent = data.user.email || "Authorised staff"; await load(); } catch (error) { announce(error instanceof Error ? error.message : "Your access could not be verified.", "error"); } }
filter.addEventListener("change", () => { offset = 0; load(); });
search.addEventListener("input", () => { globalThis.clearTimeout(searchTimer); searchTimer = globalThis.setTimeout(() => { offset = 0; load(); }, 250); });
document.querySelector("#merchant-refresh").addEventListener("click", () => { offset = 0; load(); });
more.addEventListener("click", () => { if (hasMore) load(true); });
document.querySelector("#merchant-signout").addEventListener("click", async (event) => { event.currentTarget.disabled = true; try { const { error } = await signOut(); if (error) throw error; globalThis.location.replace("/auth/login.html"); } catch (error) { announce(error instanceof Error ? error.message : "Sign out failed.", "error"); event.currentTarget.disabled = false; } });

const onboardingForm = document.querySelector("#merchant-onboarding-form");
const createButton = document.querySelector("#merchant-create");
const createResult = document.querySelector("#merchant-create-result");
onboardingForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (createButton.disabled) return;
  createButton.disabled = true; createResult.textContent = "Creating a pending verification case…";
  try {
    const payload = {
      legalBusinessName: document.querySelector("#merchant-legal-name").value.trim(),
      publicDisplayName: document.querySelector("#merchant-display-name").value.trim(),
      publicWebsiteUrl: document.querySelector("#merchant-website").value.trim() || null,
    };
    const fingerprint = JSON.stringify(payload);
    if (!onboardingRequestKey || onboardingPayloadFingerprint !== fingerprint) {
      onboardingRequestKey = globalThis.crypto.randomUUID();
      onboardingPayloadFingerprint = fingerprint;
    }
    const response = await fetch(new URL("/functions/v1/admin-merchant-onboarding", config.supabaseUrl), {
      method: "POST",
      headers: { Authorization: "Bearer " + await getToken(), "Content-Type": "application/json", Accept: "application/json", "Idempotency-Key": onboardingRequestKey },
      body: JSON.stringify(payload), cache: "no-store", credentials: "omit", redirect: "error",
    });
    let result; try { result = await response.json(); } catch { throw new Error("The onboarding service returned an unreadable response."); }
    if (!response.ok || result?.success !== true || !result?.data?.merchant?.reference || !result?.data?.verificationCase?.reference) throw new Error(result?.message || "The merchant case could not be created.");
    createResult.textContent = "Created " + result.data.merchant.reference + " · case " + result.data.verificationCase.reference + ". Status: pending verification.";
    onboardingForm.reset(); onboardingRequestKey = null; onboardingPayloadFingerprint = ""; offset = 0; await load();
  } catch (error) { createResult.textContent = error instanceof Error ? error.message : "Merchant onboarding failed."; }
  finally { createButton.disabled = false; }
});

start();
