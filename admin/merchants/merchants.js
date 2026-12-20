import { getRuntimeConfig } from "../../js/config.js";
import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";
const config = getRuntimeConfig(), supabase = getSupabaseClient();
const status = document.querySelector("#merchant-status"), content = document.querySelector("#merchant-content");
const onboardingPanel = document.querySelector("#merchant-onboarding-panel");
const evidencePanel = document.querySelector("#merchant-evidence-panel");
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
    evidencePanel.hidden = false;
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
    createResult.textContent = "Created " + result.data.merchant.reference + " · case " + result.data.verificationCase.reference + " · Case ID: " + result.data.verificationCase.id + ". Status: pending verification. Copy the Case ID into the evidence workspace below.";
    onboardingForm.reset(); onboardingRequestKey = null; onboardingPayloadFingerprint = ""; offset = 0; await load();
  } catch (error) { createResult.textContent = error instanceof Error ? error.message : "Merchant onboarding failed."; }
  finally { createButton.disabled = false; }
});

start();


const evidenceCaseInput = document.querySelector("#evidence-case-id");
const evidenceLoadButton = document.querySelector("#evidence-load");
const evidenceCaseSummary = document.querySelector("#evidence-case-summary");
const evidenceForm = document.querySelector("#merchant-evidence-form");
const evidenceRows = document.querySelector("#evidence-rows");
const evidenceUploadButton = document.querySelector("#evidence-upload");
const evidenceUploadResult = document.querySelector("#evidence-upload-result");
const evidenceFileInput = document.querySelector("#evidence-file");
const evidenceTypeInput = document.querySelector("#evidence-type");
const evidenceReviewNote = document.querySelector("#evidence-review-note");
let evidenceUploadKey = null, evidenceUploadFingerprint = "";

function evidenceCell(value) {
  const td = document.createElement("td");
  td.textContent = value ?? "—";
  return td;
}

async function loadEvidence() {
  const caseId = evidenceCaseInput.value.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(caseId)) {
    evidenceCaseSummary.textContent = "Enter a valid verification case ID.";
    return;
  }
  evidenceLoadButton.disabled = true;
  evidenceCaseSummary.textContent = "Loading private evidence…";
  evidenceRows.replaceChildren();
  try {
    const url = new URL("/functions/v1/admin-merchant-verification-evidence", config.supabaseUrl);
    url.searchParams.set("caseId", caseId);
    const response = await fetch(url.href, {
      headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The evidence service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.evidence)) throw new Error(payload?.message || "Evidence could not be loaded.");
    const record = payload.data.verificationCase;
    evidenceCaseSummary.textContent = record.reference + " · " + record.status.replaceAll("_", " ") + " · " + payload.data.evidence.length + " document(s)";
    evidenceForm.hidden = !payload.data.capabilities?.upload;
    const fragment = document.createDocumentFragment();
    if (!payload.data.evidence.length) {
      const tr = document.createElement("tr"), td = document.createElement("td");
      td.colSpan = 6; td.textContent = "No evidence has been submitted for this case yet."; tr.append(td); fragment.append(tr);
    }
    for (const item of payload.data.evidence) {
      const tr = document.createElement("tr");
      const documentCell = document.createElement("td");
      const name = document.createElement("strong"); name.textContent = item.fileName;
      const size = document.createElement("small"); size.textContent = (item.fileSizeBytes / 1024).toFixed(0) + " KB · " + item.mimeType;
      documentCell.append(name, size);
      if (item.downloadUrl) {
        const link = document.createElement("a"); link.href = item.downloadUrl; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = "Open (60 sec link)";
        documentCell.append(link);
      }
      tr.append(documentCell, evidenceCell(String(item.evidenceType).replaceAll("_", " ")), statusPill(item.status),
        evidenceCell(item.createdAt ? new Date(item.createdAt).toLocaleString() : "—"),
        evidenceCell(item.reviewedAt ? (item.reviewNote || "Reviewed") : "Not reviewed"));
      const actions = document.createElement("td");
      if (item.status === "submitted") {
        for (const decision of ["accepted", "rejected"]) {
          const button = document.createElement("button");
          button.type = "button"; button.className = "admin-button admin-button--secondary merchant-evidence-action";
          button.textContent = decision === "accepted" ? "Accept" : "Reject";
          button.addEventListener("click", () => reviewEvidence(item.id, decision, button));
          actions.append(button);
        }
      } else {
        actions.textContent = "No further action";
      }
      tr.append(actions); fragment.append(tr);
    }
    evidenceRows.replaceChildren(fragment);
  } catch (error) {
    evidenceCaseSummary.textContent = error instanceof Error ? error.message : "Evidence could not be loaded.";
  } finally { evidenceLoadButton.disabled = false; }
}

async function reviewEvidence(evidenceId, decision, button) {
  button.disabled = true;
  try {
    const response = await fetch(new URL("/functions/v1/admin-merchant-verification-evidence", config.supabaseUrl), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + await getToken(),
        "Content-Type": "application/json",
        "X-Rewario-Action": "review",
        Accept: "application/json",
      },
      body: JSON.stringify({ evidenceId, decision, reviewNote: evidenceReviewNote.value.trim() || null }),
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The review service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "The evidence review failed.");
    evidenceReviewNote.value = "";
    evidenceCaseSummary.textContent = payload.data.status + " · review recorded in the audit log.";
    await loadEvidence();
  } catch (error) {
    evidenceCaseSummary.textContent = error instanceof Error ? error.message : "The evidence review failed.";
    button.disabled = false;
  }
}

evidenceLoadButton.addEventListener("click", loadEvidence);
evidenceCaseInput.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); loadEvidence(); } });
evidenceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (evidenceUploadButton.disabled) return;
  const file = evidenceFileInput.files?.[0];
  const caseId = evidenceCaseInput.value.trim();
  if (!file || file.size < 1 || file.size > 10 * 1024 * 1024) {
    evidenceUploadResult.textContent = "Choose a non-empty PDF or image no larger than 10 MB.";
    return;
  }
  const fingerprint = [caseId, evidenceTypeInput.value, file.name, file.size, file.lastModified, file.type].join("|");
  if (!evidenceUploadKey || evidenceUploadFingerprint !== fingerprint) {
    evidenceUploadKey = globalThis.crypto.randomUUID();
    evidenceUploadFingerprint = fingerprint;
  }
  evidenceUploadButton.disabled = true;
  evidenceUploadResult.textContent = "Validating and securely storing the document…";
  try {
    const response = await fetch(new URL("/functions/v1/admin-merchant-verification-evidence", config.supabaseUrl), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + await getToken(),
        "Content-Type": file.type,
        "X-Rewario-Action": "upload",
        "X-Verification-Case-Id": caseId,
        "X-Evidence-Type": evidenceTypeInput.value,
        "X-File-Name": encodeURIComponent(file.name),
        "Idempotency-Key": evidenceUploadKey,
        Accept: "application/json",
      },
      body: await file.arrayBuffer(),
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The upload service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !payload?.data?.evidenceId) throw new Error(payload?.message || "The evidence upload failed.");
    evidenceUploadResult.textContent = "Evidence recorded: " + payload.data.evidenceId;
    evidenceUploadKey = null; evidenceUploadFingerprint = ""; evidenceFileInput.value = "";
    await loadEvidence();
  } catch (error) {
    evidenceUploadResult.textContent = error instanceof Error ? error.message : "The evidence upload failed. Retry without changing the file.";
  } finally { evidenceUploadButton.disabled = false; }
});
