import { getRuntimeConfig } from "../../js/config.js";
import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";
const config = getRuntimeConfig(), supabase = getSupabaseClient();
const status = document.querySelector("#merchant-status"), content = document.querySelector("#merchant-content");
const merchantInvitationResult = document.querySelector("#merchant-invitation-result");
const merchantInvitationToken = document.querySelector("#merchant-invitation-token");
const merchantInvitationDetail = document.querySelector("#merchant-invitation-detail");
const onboardingPanel = document.querySelector("#merchant-onboarding-panel");
const evidencePanel = document.querySelector("#merchant-evidence-panel");
const decisionPanel = document.querySelector("#merchant-decision-panel");
const identity = document.querySelector("#merchant-identity"), rows = document.querySelector("#merchant-rows");
const filter = document.querySelector("#merchant-filter"), search = document.querySelector("#merchant-search");
const more = document.querySelector("#merchant-more"), pageLabel = document.querySelector("#merchant-page");
let offset = 0, hasMore = false, busy = false, searchTimer, onboardingRequestKey = null, onboardingPayloadFingerprint = "", currentUserId = null;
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
      tr.append(merchant, statusPill(item.verification_level === "pilot_basic" ? "pilot_basic" : item.verification_status), statusPill(item.verification_level === "pilot_basic" ? "pilot_accepted" : item.agreement_status), statusPill(item.merchant_status));
      tr.append(cell(String(stores.active || 0) + " active / " + String(stores.total || 0) + " total · " + String(stores.pending || 0) + " pending"));
      tr.append(cell(String(listings.published || 0) + " published / " + String(listings.total || 0) + " total · " + String(listings.under_review || 0) + " in review"));
      const agreementCell = document.createElement("td");
      if (payload.data.capabilities?.agreement_access) {
        const agreementButton = document.createElement("button");
        agreementButton.type = "button";
        agreementButton.className = "admin-button admin-button--secondary merchant-open-agreements";
        agreementButton.textContent = "Open agreements";
        agreementButton.addEventListener("click", () => openAgreementWorkspace(item.id, item.display_name, item.reference));
        agreementCell.append(agreementButton);
      }
      if (payload.data.capabilities?.membership_management && !item.owner_active &&
          item.verification_status === "verified" && item.verification_level !== "pilot_basic" && item.agreement_status === "signed" && item.merchant_status === "active") {
        const ownerButton = document.createElement("button");
        ownerButton.type = "button";
        ownerButton.className = "admin-button admin-button--secondary merchant-open-agreements";
        ownerButton.textContent = "Invite initial owner";
        ownerButton.addEventListener("click", () => createInitialOwnerInvitation(item));
        agreementCell.append(ownerButton);
      }
      if (!agreementCell.childNodes.length) agreementCell.textContent = "Restricted";
      tr.append(agreementCell);
      fragment.append(tr);
    }
    rows.append(fragment); offset += payload.data.items.length; hasMore = payload.data.page?.has_more === true; more.hidden = !hasMore;
    onboardingPanel.hidden = !payload.data.capabilities?.onboarding;
    evidencePanel.hidden = !payload.data.capabilities?.verification_access;
    pageLabel.textContent = offset + " of " + (payload.data.page?.total ?? offset) + " merchant records"; content.hidden = false;
    announce(payload.data.items.length ? "Merchant governance register loaded." : "No merchants match this filter.");
  } catch (error) { announce(error instanceof Error ? error.message : "Merchant access could not be verified.", "error"); if (error?.status === 401 || error?.status === 403) { content.hidden = true; onboardingPanel.hidden = true; } }
  finally { busy = false; more.disabled = false; }
}
async function createInitialOwnerInvitation(merchant) {
  const email = globalThis.prompt("Enter the verified primary contact email for " + merchant.display_name + ":");
  if (!email) return;
  try {
    announce("Checking the merchant's current owner invitation…");
    const teamUrl = new URL("/functions/v1/admin-merchant-memberships", config.supabaseUrl);
    teamUrl.searchParams.set("merchantId", merchant.id);
    const teamResponse = await fetch(teamUrl.href, {
      headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let teamPayload; try { teamPayload = await teamResponse.json(); } catch { throw new Error("The merchant team register returned an unreadable response."); }
    if (!teamResponse.ok || teamPayload?.success !== true) throw new Error(teamPayload?.message || "The merchant team register could not be loaded.");
    const pendingOwner = (teamPayload.data?.invitations || []).find((item) => item.member_role === "merchant_owner" && item.invitation_status === "pending");
    if (pendingOwner) {
      if (!globalThis.confirm("A pending initial owner invitation already exists for " + pendingOwner.target_email + ". Revoke it and create a replacement token?")) return;
      const revokeResponse = await fetch(new URL("/functions/v1/admin-merchant-memberships", config.supabaseUrl), {
        method: "POST",
        headers: { Authorization: "Bearer " + await getToken(), "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action: "revoke_invitation", invitationId: pendingOwner.id }),
        cache: "no-store", credentials: "omit", redirect: "error",
      });
      let revokePayload; try { revokePayload = await revokeResponse.json(); } catch { throw new Error("The previous invitation could not be revoked."); }
      if (!revokeResponse.ok || revokePayload?.success !== true) throw new Error(revokePayload?.message || "The previous invitation could not be revoked.");
    }
    announce("Creating the initial merchant owner invitation…");
    const response = await fetch(new URL("/functions/v1/admin-merchant-memberships", config.supabaseUrl), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + await getToken(),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ action: "create_invitation", merchantId: merchant.id, email: email.trim(), role: "merchant_owner" }),
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The merchant invitation service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !payload?.data?.invitationToken) {
      throw new Error(payload?.message || "The initial owner invitation could not be created.");
    }
    merchantInvitationToken.value = payload.data.invitationToken;
    merchantInvitationDetail.textContent = merchant.display_name + " · " + payload.data.invitation.email +
      " · Expires " + new Date(payload.data.invitation.expiresAt).toLocaleString() +
      ". Copy the token and deliver it using a verified private channel. Rewario has not emailed the recipient.";
    merchantInvitationResult.hidden = false;
    announce("Initial owner invitation created. Copy the token before closing this panel.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "The owner invitation failed.", "error");
  }
}

async function start() { try { const { data, error } = await supabase.auth.getUser(); if (error || !data?.user) { globalThis.location.replace("/auth/login.html"); return; } currentUserId = data.user.id; identity.textContent = data.user.email || "Authorised staff"; await load(); } catch (error) { announce(error instanceof Error ? error.message : "Your access could not be verified.", "error"); } }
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
    createResult.textContent = "Created " + result.data.merchant.reference + " · Merchant ID: " + result.data.merchant.id + " · case " + result.data.verificationCase.reference + " · Case ID: " + result.data.verificationCase.id + ". Status: pending verification. Copy the Case ID into the evidence workspace below.";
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
      if (item.status === "submitted" && payload.data.capabilities?.review) {
        for (const decision of ["accepted", "rejected"]) {
          const button = document.createElement("button");
          button.type = "button"; button.className = "admin-button admin-button--secondary merchant-evidence-action";
          button.textContent = decision === "accepted" ? "Accept" : "Reject";
          button.addEventListener("click", () => reviewEvidence(item.id, decision, button));
          actions.append(button);
        }
      } else {
        actions.textContent = item.status === "submitted" ? "Awaiting an authorised evidence reviewer" : "No further action";
      }
      tr.append(actions); fragment.append(tr);
    }
    evidenceRows.replaceChildren(fragment);
    await loadDecision();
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


const decisionForm = document.querySelector("#decision-proposal-form");
const decisionCaseSummary = document.querySelector("#decision-case-summary");
const decisionProposalResult = document.querySelector("#decision-proposal-result");
const decisionPending = document.querySelector("#decision-pending");
const decisionCheckerControls = document.querySelector("#decision-checker-controls");
const decisionMakerWarning = document.querySelector("#decision-maker-warning");
const decisionReviewNote = document.querySelector("#decision-review-note");
const decisionOutcomeInput = document.querySelector("#decision-outcome");
const decisionReasonInput = document.querySelector("#decision-reason");
function updateDecisionReasonOptions() {
  const approvedOutcome = decisionOutcomeInput.value === "verified";
  for (const option of decisionReasonInput.options) {
    const approvalOnly = ["identity_confirmed", "documents_satisfactory"].includes(option.value);
    option.disabled = approvedOutcome ? !approvalOnly && option.value !== "other" : approvalOnly;
  }
  if (decisionReasonInput.selectedOptions[0]?.disabled) {
    const available = Array.from(decisionReasonInput.options).find((option) => !option.disabled);
    if (available) decisionReasonInput.value = available.value;
  }
}
decisionOutcomeInput.addEventListener("change", updateDecisionReasonOptions);
updateDecisionReasonOptions();
let decisionIdempotencyKey = null, decisionPayloadFingerprint = "";

async function loadDecision() {
  const caseId = evidenceCaseInput.value.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(caseId)) {
    decisionPanel.hidden = true;
    return;
  }
  try {
    const url = new URL("/functions/v1/admin-merchant-verification-decisions", config.supabaseUrl);
    url.searchParams.set("caseId", caseId);
    const response = await fetch(url.href, {
      headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The decision service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.proposals)) throw new Error(payload?.message || "The decision workflow could not be loaded.");
    const record = payload.data.verificationCase;
    const pending = payload.data.proposals.find((item) => item.proposal_status === "pending") || null;
    decisionPanel.hidden = false;
    decisionCaseSummary.textContent = record.reference + " · " + record.status.replaceAll("_", " ") +
      " · " + (record.status === "approved" ? "verification approved; activation still pending" :
        record.status === "rejected" ? "verification rejected" : "merchant is not yet verified");
    decisionForm.hidden = !payload.data.capabilities?.canPropose || Boolean(pending) ||
      !["under_review", "awaiting_evidence"].includes(record.status);
    decisionPending.hidden = !pending;
    decisionCheckerControls.hidden = true;
    decisionMakerWarning.hidden = true;
    if (pending) {
      document.querySelector("#decision-reference").textContent = pending.proposal_reference;
      document.querySelector("#decision-details").textContent =
        "Proposed outcome: " + pending.proposed_outcome.replaceAll("_", " ") +
        " · reason: " + pending.reason_code.replaceAll("_", " ") +
        " · " + pending.decision_summary;
      document.querySelector("#decision-maker").textContent =
        "Proposed by staff account " + pending.proposed_by_admin_user_id +
        " on " + new Date(pending.proposed_at).toLocaleString();
      const isMaker = pending.proposed_by_admin_user_id === currentUserId ||
        record.openedBy === currentUserId;
      if (payload.data.capabilities?.canApprove && !isMaker) {
        decisionCheckerControls.hidden = false;
      } else if (isMaker) {
        decisionMakerWarning.hidden = false;
      }
    } else if (payload.data.proposals.length) {
      const latest = payload.data.proposals[0];
      decisionCaseSummary.textContent += " · latest proposal: " + latest.proposal_status.replaceAll("_", " ");
    }
  } catch (error) {
    decisionPanel.hidden = false;
    decisionCaseSummary.textContent = error instanceof Error ? error.message : "The decision workflow could not be loaded.";
    decisionForm.hidden = true;
    decisionPending.hidden = true;
  }
}

decisionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = document.querySelector("#decision-propose");
  if (button.disabled) return;
  const payload = {
    caseId: evidenceCaseInput.value.trim(),
    outcome: document.querySelector("#decision-outcome").value,
    reasonCode: document.querySelector("#decision-reason").value,
    summary: document.querySelector("#decision-summary").value.trim(),
  };
  const fingerprint = JSON.stringify(payload);
  if (!decisionIdempotencyKey || decisionPayloadFingerprint !== fingerprint) {
    decisionIdempotencyKey = globalThis.crypto.randomUUID();
    decisionPayloadFingerprint = fingerprint;
  }
  button.disabled = true;
  decisionProposalResult.textContent = "Submitting the decision for independent approval…";
  try {
    const response = await fetch(new URL("/functions/v1/admin-merchant-verification-decisions", config.supabaseUrl), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + await getToken(),
        "Content-Type": "application/json",
        "X-Rewario-Action": "propose",
        "Idempotency-Key": decisionIdempotencyKey,
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let result; try { result = await response.json(); } catch { throw new Error("The decision service returned an unreadable response."); }
    if (!response.ok || result?.success !== true || !result?.data?.proposalId) throw new Error(result?.message || "The decision proposal could not be submitted.");
    decisionProposalResult.textContent = "Proposal " + result.data.reference + " submitted. A different authorised checker must review it.";
    decisionIdempotencyKey = null; decisionPayloadFingerprint = "";
    await loadDecision();
  } catch (error) {
    decisionProposalResult.textContent = error instanceof Error ? error.message : "The decision proposal failed. Retry without changing the request.";
  } finally { button.disabled = false; }
});

async function reviewDecision(decision, button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const payload = {
      proposalId: "",
      decision,
      note: decisionReviewNote.value.trim() || null,
    };
    // The reference displayed to staff is human-readable; resolve the proposal UUID
    // from the current case response before sending the review action.
    const caseUrl = new URL("/functions/v1/admin-merchant-verification-decisions", config.supabaseUrl);
    caseUrl.searchParams.set("caseId", evidenceCaseInput.value.trim());
    const current = await fetch(caseUrl.href, {
      headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    const currentPayload = await current.json();
    const pending = currentPayload?.data?.proposals?.find((item) => item.proposal_status === "pending");
    if (!current.ok || currentPayload?.success !== true || !pending?.id) throw new Error("The pending decision proposal could not be resolved.");
    payload.proposalId = pending.id;
    const response = await fetch(new URL("/functions/v1/admin-merchant-verification-decisions", config.supabaseUrl), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + await getToken(),
        "Content-Type": "application/json",
        "X-Rewario-Action": "review",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let result; try { result = await response.json(); } catch { throw new Error("The checker service returned an unreadable response."); }
    if (!response.ok || result?.success !== true) throw new Error(result?.message || "The checker decision could not be recorded.");
    decisionReviewNote.value = "";
    decisionCaseSummary.textContent = result.data.caseStatus.replaceAll("_", " ") +
      " · verification " + result.data.verificationStatus +
      " · merchant account " + result.data.merchantStatus +
      " · agreement signing and activation remain separate.";
    await loadEvidence();
  } catch (error) {
    decisionCaseSummary.textContent = error instanceof Error ? error.message : "The checker decision failed.";
  } finally { button.disabled = false; }
}

document.querySelector("#decision-approve").addEventListener("click", (event) => reviewDecision("approve", event.currentTarget));
document.querySelector("#decision-return").addEventListener("click", (event) => reviewDecision("return", event.currentTarget));


const agreementPanel = document.querySelector("#merchant-agreement-panel");
const agreementMerchantId = document.querySelector("#agreement-merchant-id");
const agreementMerchantSummary = document.querySelector("#agreement-merchant-summary");
const agreementIssuedForm = document.querySelector("#agreement-issued-form");
const agreementSignedForm = document.querySelector("#agreement-signed-form");
const agreementRows = document.querySelector("#agreement-rows");
const agreementActionNote = document.querySelector("#agreement-action-note");
const agreementActionResult = document.querySelector("#agreement-action-result");
const agreementIssueResult = document.querySelector("#agreement-issue-result");
const agreementSignedResult = document.querySelector("#agreement-signed-result");
const merchantPilotForm = document.querySelector("#merchant-pilot-acceptance-form");
const merchantPilotResult = document.querySelector("#merchant-pilot-result");
let agreementCapabilities = { canManage: false, canVerify: false, canActivate: false, canTerminate: false };
let agreementMerchant = null;
let issuedUploadKey = null, issuedUploadFingerprint = "";
let signedUploadKey = null, signedUploadFingerprint = "";

function openAgreementWorkspace(merchantId, displayName, reference) {
  agreementPanel.hidden = false;
  agreementMerchantId.value = merchantId;
  agreementMerchantSummary.textContent = (displayName || "Merchant") + " · " + (reference || "") + " · Loading private agreement records…";
  agreementPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  loadAgreements();
}

function agreementDate(value) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleString();
}

function agreementLink(label, url) {
  const link = document.createElement("a");
  link.textContent = label;
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

async function loadAgreements() {
  const merchantId = agreementMerchantId.value.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(merchantId)) {
    agreementActionResult.textContent = "Choose a valid merchant from the register.";
    return;
  }
  agreementActionResult.textContent = "Loading agreement history…";
  try {
    const url = new URL("/functions/v1/admin-merchant-agreements", config.supabaseUrl);
    url.searchParams.set("merchantId", merchantId);
    const response = await fetch(url.href, {
      headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The agreement service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.agreements)) {
      throw new Error(payload?.message || "Merchant agreements could not be loaded.");
    }
    agreementMerchant = payload.data.merchant;
    agreementCapabilities = payload.data.capabilities || agreementCapabilities;
    agreementMerchantSummary.textContent = agreementMerchant.displayName + " · " + agreementMerchant.reference +
      " · verification: " + agreementMerchant.verificationStatus.replaceAll("_", " ") +
      " · agreement: " + agreementMerchant.agreementStatus.replaceAll("_", " ") +
      " · account: " + agreementMerchant.merchantStatus.replaceAll("_", " ") +
      " · participation: " + (agreementMerchant.verificationLevel === "pilot_basic" ? "supervised pilot" : agreementMerchant.verificationLevel || "standard");

    const canIssue = agreementCapabilities.canManage &&
      agreementMerchant.verificationStatus === "verified" &&
      ["not_signed", "expired"].includes(agreementMerchant.agreementStatus) &&
      ["pending", "inactive"].includes(agreementMerchant.merchantStatus);
    agreementIssuedForm.hidden = !canIssue;
    merchantPilotForm.hidden = !agreementCapabilities.canManage || Boolean(payload.data.pilotAcceptance?.revokedAt) ||
      !["pending", "inactive"].includes(agreementMerchant.merchantStatus) ||
      ["rejected", "suspended"].includes(agreementMerchant.verificationStatus) ||
      ["expired", "terminated"].includes(agreementMerchant.agreementStatus);
    const issuedAgreements = payload.data.agreements.filter((item) => item.status === "issued");
    agreementSignedForm.hidden = !agreementCapabilities.canManage || issuedAgreements.length === 0;
    const target = document.querySelector("#agreement-signed-target");
    target.replaceChildren();
    for (const item of issuedAgreements) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.reference + " · v" + item.version;
      target.append(option);
    }

    agreementRows.replaceChildren();
    const fragment = document.createDocumentFragment();
    const agreementEntries = [...payload.data.agreements];
    if (payload.data.pilotAcceptance && !payload.data.pilotAcceptance.revokedAt) {
      const pilot = payload.data.pilotAcceptance;
      agreementEntries.unshift({
        id: pilot.id, reference: pilot.reference, version: pilot.termsVersion,
        templateReference: "Rewario Pilot Participation Terms", status: "pilot_accepted",
        issuedAt: pilot.acceptedAt, expiresAt: null, issuedBy: pilot.acceptedBy,
        signedCopyUploadedBy: null, signerName: pilot.contactName,
        signerTitle: pilot.contactTitle || "Pilot contact",
        signerEmail: pilot.contactEmail || pilot.contactPhone,
        pilotChannel: pilot.channel, pilotReviewDueAt: pilot.reviewDueAt,
        pilotIdentityCheck: pilot.identityCheckMethod,
      });
    }
    for (const item of agreementEntries) {
      const tr = document.createElement("tr");
      const title = document.createElement("td");
      const strong = document.createElement("strong"), small = document.createElement("small");
      strong.textContent = item.reference;
      small.textContent = "Version " + item.version + " · " + item.templateReference;
      title.append(strong, small);
      const statusCell = statusPill(item.status);
      const dates = cell("Issued " + agreementDate(item.issuedAt) + " · Expires " + agreementDate(item.expiresAt));
      const signer = cell(item.signerName ? item.signerName + " · " + item.signerTitle + " · " + item.signerEmail : "No signed copy received");
      const documents = document.createElement("td");
      if (item.status === "pilot_accepted") documents.textContent = "Digital acceptance · " + item.pilotChannel + " · " + item.pilotIdentityCheck + " check · review due " + agreementDate(item.pilotReviewDueAt);
      if (item.issuedDownloadUrl) documents.append(agreementLink("Issued PDF", item.issuedDownloadUrl));
      if (item.signedDownloadUrl) {
        if (documents.childNodes.length) documents.append(document.createTextNode(" · "));
        documents.append(agreementLink("Signed PDF", item.signedDownloadUrl));
      }
      if (!documents.childNodes.length) documents.textContent = "Private document link unavailable";
      const actions = document.createElement("td");
      let actionCount = 0;
      const addAction = (label, action) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "admin-button admin-button--secondary merchant-agreement-action";
        button.textContent = label;
        button.addEventListener("click", () => runAgreementAction(action, item));
        actions.append(button);
        actionCount++;
      };
      const isIssuerOrUploader = item.issuedBy === currentUserId || item.signedCopyUploadedBy === currentUserId;
      if (item.status === "pilot_accepted" && agreementCapabilities.canManage) {
        addAction("Move to standard onboarding", "revoke-pilot-acceptance");
      }
      if (item.status === "signed_copy_received" && agreementCapabilities.canVerify && !isIssuerOrUploader) {
        addAction("Verify signed copy", "verify-signed");
      }
      if (["signed", "pilot_accepted"].includes(item.status) && agreementCapabilities.canActivate &&
          ["pending", "inactive"].includes(agreementMerchant.merchantStatus) && !isIssuerOrUploader) {
        addAction("Activate merchant", "activate");
      }
      if (["issued", "signed_copy_received", "signed"].includes(item.status) &&
          agreementCapabilities.canManage && item.expiresAt && new Date(item.expiresAt).getTime() <= Date.now()) {
        addAction("Mark expired", "expire");
      }
      if (["issued", "signed_copy_received", "signed"].includes(item.status) && agreementCapabilities.canTerminate) {
        addAction("Terminate", "terminate");
      }
      if (!actionCount) actions.textContent = "No action available to this account";
      tr.append(title, statusCell, dates, signer, documents, actions);
      fragment.append(tr);
    }
    agreementRows.append(fragment);
    if (!agreementEntries.length) {
      const tr = document.createElement("tr"), td = document.createElement("td");
      td.colSpan = 6; td.textContent = "No agreement has been issued for this merchant.";
      tr.append(td); agreementRows.append(tr);
    }
    agreementActionResult.textContent = "Private agreement history loaded. Document links expire after " +
      String(payload.data.privateLinksExpireInSeconds || 60) + " seconds.";
  } catch (error) {
    agreementActionResult.textContent = error instanceof Error ? error.message : "Merchant agreement records could not be loaded.";
    agreementIssuedForm.hidden = true;
    agreementSignedForm.hidden = true;
  }
}

async function submitAgreementPdf(kind, form, button, resultElement) {
  if (button.disabled) return;
  const merchantId = agreementMerchantId.value.trim();
  const fileSelector = kind === "issued_document" ? "#agreement-issued-file" : "#agreement-signed-file";
  const file = document.querySelector(fileSelector).files?.[0];
  if (!file || file.size < 1 || file.size > 15 * 1024 * 1024) {
    resultElement.textContent = "Choose a PDF file no larger than 15 MB.";
    return;
  }
  const issued = kind === "issued_document";
  const metadata = issued ? {
    merchantId,
    version: document.querySelector("#agreement-version").value.trim(),
    template: document.querySelector("#agreement-template-reference").value.trim(),
    expiry: document.querySelector("#agreement-expires-at").value,
    fileName: file.name, size: file.size, modified: file.lastModified,
  } : {
    merchantId,
    agreementId: document.querySelector("#agreement-signed-target").value,
    signerName: document.querySelector("#agreement-signer-name").value.trim(),
    signerTitle: document.querySelector("#agreement-signer-title").value.trim(),
    signerEmail: document.querySelector("#agreement-signer-email").value.trim().toLowerCase(),
    signedOn: document.querySelector("#agreement-signed-on").value,
    authority: document.querySelector("#agreement-authority-confirmed").checked,
    fileName: file.name, size: file.size, modified: file.lastModified,
  };
  const fingerprint = JSON.stringify(metadata);
  let key;
  if (issued) {
    if (!issuedUploadKey || issuedUploadFingerprint !== fingerprint) {
      issuedUploadKey = globalThis.crypto.randomUUID();
      issuedUploadFingerprint = fingerprint;
    }
    key = issuedUploadKey;
  } else {
    if (!signedUploadKey || signedUploadFingerprint !== fingerprint) {
      signedUploadKey = globalThis.crypto.randomUUID();
      signedUploadFingerprint = fingerprint;
    }
    key = signedUploadKey;
  }
  button.disabled = true;
  resultElement.textContent = "Securely uploading and validating the agreement PDF…";
  try {
    const headers = {
      Authorization: "Bearer " + await getToken(),
      "Content-Type": "application/pdf",
      "X-Rewario-Action": issued ? "upload-issued" : "upload-signed",
      "X-Merchant-Id": merchantId,
      "X-File-Name": encodeURIComponent(file.name),
      "Idempotency-Key": key,
      Accept: "application/json",
    };
    if (issued) {
      headers["X-Agreement-Version"] = metadata.version;
      headers["X-Template-Reference"] = metadata.template;
      if (metadata.expiry) {
        const [year, month, day] = metadata.expiry.split("-").map(Number);
        headers["X-Agreement-Expires-At"] = new Date(year, month - 1, day, 23, 59, 59).toISOString();
      }
    } else {
      headers["X-Agreement-Id"] = metadata.agreementId;
      headers["X-Signer-Name"] = metadata.signerName;
      headers["X-Signer-Title"] = metadata.signerTitle;
      headers["X-Signer-Email"] = metadata.signerEmail;
      headers["X-Signed-On"] = metadata.signedOn;
      headers["X-Signer-Authority-Confirmed"] = metadata.authority ? "true" : "false";
    }
    const response = await fetch(new URL("/functions/v1/admin-merchant-agreements", config.supabaseUrl), {
      method: "POST", headers, body: file,
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The agreement service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !payload?.data?.agreementId) throw new Error(payload?.message || "The agreement document could not be recorded.");
    resultElement.textContent = payload.data.agreementReference
      ? "Agreement " + payload.data.agreementReference + " · " + payload.data.status + "."
      : "Agreement document upload completed.";
    if (issued) { issuedUploadKey = null; issuedUploadFingerprint = ""; form.reset(); }
    else { signedUploadKey = null; signedUploadFingerprint = ""; form.reset(); }
    await loadAgreements();
  } catch (error) {
    resultElement.textContent = error instanceof Error ? error.message : "Agreement upload failed. Retry without changing the request.";
  } finally { button.disabled = false; }
}

async function runAgreementAction(action, agreement) {
  agreementActionResult.textContent = "Processing agreement action…";
  const note = agreementActionNote.value.trim();
  if (["verify-signed", "terminate", "revoke-pilot-acceptance"].includes(action) && note.length < 10) {
    agreementActionResult.textContent = "Enter a reason of at least 10 characters before continuing.";
    return;
  }
  const payload = action === "activate"
    ? { merchantId: agreementMerchantId.value.trim() }
    : action === "revoke-pilot-acceptance"
      ? { acceptanceId: agreement.id, note }
      : action === "expire"
      ? { agreementId: agreement.id }
      : action === "verify-signed"
        ? { agreementId: agreement.id, note }
        : { agreementId: agreement.id, note };
  try {
    const response = await fetch(new URL("/functions/v1/admin-merchant-agreements", config.supabaseUrl), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + await getToken(),
        "Content-Type": "application/json",
        "X-Rewario-Action": action,
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let result; try { result = await response.json(); } catch { throw new Error("The agreement service returned an unreadable response."); }
    if (!response.ok || result?.success !== true) throw new Error(result?.message || "The agreement action could not be completed.");
    agreementActionNote.value = "";
    agreementActionResult.textContent = result.message || "Agreement action completed.";
    await loadAgreements();
    offset = 0; await load();
  } catch (error) {
    agreementActionResult.textContent = error instanceof Error ? error.message : "The agreement action failed.";
  }
}

merchantPilotForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = merchantPilotForm.querySelector('button[type="submit"]');
  const email = document.querySelector("#merchant-pilot-contact-email").value.trim().toLowerCase();
  const phone = document.querySelector("#merchant-pilot-contact-phone").value.trim();
  if (!email && !phone) { merchantPilotResult.textContent = "Enter at least one reachable email or phone number."; return; }
  button.disabled = true; merchantPilotResult.textContent = "Recording pilot acceptance…";
  try {
    const response = await fetch(new URL("/functions/v1/admin-merchant-agreements", config.supabaseUrl), {
      method: "POST",
      headers: { Authorization: "Bearer " + await getToken(), "Content-Type": "application/json", "X-Rewario-Action": "record-pilot-acceptance", Accept: "application/json" },
      body: JSON.stringify({
        merchantId: agreementMerchantId.value.trim(),
        termsConfirmed: document.querySelector("#merchant-pilot-terms-confirmed").checked,
        contactName: document.querySelector("#merchant-pilot-contact-name").value.trim(),
        contactTitle: document.querySelector("#merchant-pilot-contact-title").value.trim() || null,
        contactEmail: email || null, contactPhone: phone || null,
        acceptanceChannel: document.querySelector("#merchant-pilot-channel").value,
        identityCheckMethod: document.querySelector("#merchant-pilot-check-method").value,
        identityCheckNote: document.querySelector("#merchant-pilot-check-note").value.trim(),
        evidenceReference: document.querySelector("#merchant-pilot-evidence").value.trim() || null,
      }), cache: "no-store", credentials: "omit", redirect: "error",
    });
    const result = await response.json();
    if (!response.ok || result?.success !== true) throw new Error(result?.message || "Pilot acceptance could not be recorded.");
    merchantPilotForm.reset();
    merchantPilotResult.textContent = "Pilot acceptance recorded. A separate authorised administrator must activate the merchant.";
    await loadAgreements(); offset = 0; await load();
  } catch (error) {
    merchantPilotResult.textContent = error instanceof Error ? error.message : "Pilot acceptance could not be recorded.";
  } finally { button.disabled = false; }
});

agreementIssuedForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitAgreementPdf("issued_document", agreementIssuedForm, document.querySelector("#agreement-issue-submit"), agreementIssueResult);
});
agreementSignedForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitAgreementPdf("signed_copy", agreementSignedForm, document.querySelector("#agreement-signed-submit"), agreementSignedResult);
});
document.querySelector("#agreement-refresh").addEventListener("click", loadAgreements);
document.querySelector("#agreement-close").addEventListener("click", () => { agreementPanel.hidden = true; });

document.querySelector("#merchant-invitation-copy")?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(merchantInvitationToken.value);
    announce("Invitation token copied. Send it only to the verified merchant contact.");
  } catch {
    merchantInvitationToken.focus();
    merchantInvitationToken.select();
    announce("Select and copy the invitation token manually.");
  }
});
document.querySelector("#merchant-invitation-close")?.addEventListener("click", () => {
  merchantInvitationToken.value = "";
  merchantInvitationResult.hidden = true;
});
