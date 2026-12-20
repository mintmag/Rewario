import { getRuntimeConfig } from "../../js/config.js";
import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";

const config = getRuntimeConfig(), supabase = getSupabaseClient();
const status = document.querySelector("#supplier-status");
const onboardingPanel = document.querySelector("#supplier-onboarding-panel");
const registerPanel = document.querySelector("#supplier-register");
const rows = document.querySelector("#supplier-rows");
const filter = document.querySelector("#supplier-filter");
const search = document.querySelector("#supplier-search");
const more = document.querySelector("#supplier-more");
const pageLabel = document.querySelector("#supplier-page");
const identity = document.querySelector("#supplier-identity");
let offset = 0, hasMore = false, busy = false, searchTimer, createKey = "", createFingerprint = "";

function announce(message, kind = "info") { status.textContent = message; status.dataset.kind = kind; status.hidden = !message; }
async function getToken() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
  return data.session.access_token;
}
async function load(append = false) {
  if (busy) return; busy = true; more.disabled = true; announce("Loading private supplier governance records…");
  try {
    const url = new URL("/functions/v1/admin-supplier-governance", config.supabaseUrl);
    url.searchParams.set("verification", filter.value); url.searchParams.set("q", search.value.trim());
    url.searchParams.set("limit", "25"); url.searchParams.set("offset", String(offset));
    const response = await fetch(url.href, { headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" }, cache: "no-store", credentials: "omit", redirect: "error" });
    let payload; try { payload = await response.json(); } catch { throw new Error("The supplier register returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.items)) throw new Error(payload?.message || "Supplier governance could not be loaded.");
    if (!append) rows.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const item of payload.data.items) {
      const tr = document.createElement("tr"), supplier = document.createElement("td");
      const name = document.createElement("strong"), reference = document.createElement("small");
      name.textContent = item.trading_name || item.legal_name;
      reference.textContent = item.legal_name + " · " + item.reference;
      supplier.append(name, reference);
      const typeCountry = document.createElement("td");
      typeCountry.textContent = String(item.business_type).replaceAll("_", " ") + " · " + item.country_code;
      const state = (value) => { const td = document.createElement("td"), pill = document.createElement("span"); pill.className = "supplier-state"; pill.dataset.state = value; pill.textContent = String(value || "unknown").replaceAll("_", " "); td.append(pill); return td; };
      const caseCell = document.createElement("td");
      if (item.verification_case) {
        const caseRef = document.createElement("strong"), caseState = document.createElement("small");
        caseRef.textContent = item.verification_case.reference; caseState.textContent = String(item.verification_case.status).replaceAll("_", " ");
        caseCell.append(caseRef, caseState);
      } else caseCell.textContent = "No open case";
      tr.append(supplier, typeCountry, state(item.verification_status), state(item.agreement_status), state(item.supplier_status), caseCell);
      fragment.append(tr);
    }
    rows.append(fragment); offset += payload.data.items.length; hasMore = payload.data.page?.has_more === true;
    more.hidden = !hasMore; pageLabel.textContent = offset + " of " + (payload.data.page?.total ?? offset) + " supplier records";
    onboardingPanel.hidden = !payload.data.capabilities?.onboarding;
    registerPanel.hidden = false;
    announce(payload.data.items.length ? "Supplier governance register loaded." : "No suppliers match this filter.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "Supplier access could not be verified.", "error");
    if (error?.status === 401 || error?.status === 403) { onboardingPanel.hidden = true; registerPanel.hidden = true; }
  } finally { busy = false; more.disabled = false; }
}
document.querySelector("#supplier-onboarding-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, submit = document.querySelector("#supplier-create"), result = document.querySelector("#supplier-create-result");
  const payload = {
    legalBusinessName: document.querySelector("#supplier-legal-name").value.trim(),
    tradingName: document.querySelector("#supplier-trading-name").value.trim(),
    businessType: document.querySelector("#supplier-business-type").value,
    countryCode: document.querySelector("#supplier-country-code").value.trim().toUpperCase(),
    businessEmail: document.querySelector("#supplier-business-email").value.trim().toLowerCase(),
    businessPhone: document.querySelector("#supplier-business-phone").value.trim(),
    websiteUrl: document.querySelector("#supplier-website").value.trim(),
    businessAddress: document.querySelector("#supplier-business-address").value.trim(),
  };
  const fingerprint = JSON.stringify(payload);
  if (fingerprint !== createFingerprint) { createFingerprint = fingerprint; createKey = crypto.randomUUID(); }
  submit.disabled = true; result.textContent = "Creating pending supplier case…";
  try {
    const response = await fetch(new URL("/functions/v1/admin-supplier-onboarding", config.supabaseUrl), {
      method: "POST",
      headers: { Authorization: "Bearer " + await getToken(), "Content-Type": "application/json", Accept: "application/json", "Idempotency-Key": createKey },
      body: JSON.stringify(payload), cache: "no-store", credentials: "omit", redirect: "error",
    });
    let data; try { data = await response.json(); } catch { throw new Error("The supplier onboarding service returned an unreadable response."); }
    if (!response.ok || data?.success !== true) throw new Error(data?.message || "Supplier onboarding could not be created.");
    result.textContent = "Created " + data.data.supplier.reference + " · Verification case " + data.data.verificationCase.reference + ". Supplier remains pending, unverified and not contracted.";
    form.reset(); document.querySelector("#supplier-country-code").value = "NG"; createKey = ""; createFingerprint = "";
    offset = 0; await load(false);
  } catch (error) { result.textContent = error instanceof Error ? error.message : "Supplier onboarding failed."; }
  finally { submit.disabled = false; }
});
document.querySelector("#supplier-refresh").addEventListener("click", () => { offset = 0; load(false); });
more.addEventListener("click", () => load(true));
filter.addEventListener("change", () => { offset = 0; load(false); });
search.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { offset = 0; load(false); }, 250); });
document.querySelector("#supplier-signout").addEventListener("click", async () => { await signOut(); globalThis.location.replace("/auth/login.html"); });

async function start() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.user) { announce("Sign in with your Rewario administrator account to continue.", "error"); return; }
  identity.textContent = data.session.user.email || "Authenticated administrator";
  await load(false);
}
await start();
