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
let offset = 0, hasMore = false, busy = false, searchTimer, createKey = "", createFingerprint = "", activeEvidenceCaseId = "", evidenceCapabilities = { upload: false, review: false }, evidenceUploadKey = "", evidenceUploadFingerprint = "";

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
      const evidenceCell = document.createElement("td");
      if (item.verification_case && payload.data.capabilities?.verification_access) {
        const evidenceButton = document.createElement("button");
        evidenceButton.type = "button"; evidenceButton.className = "admin-button admin-button--secondary";
        evidenceButton.textContent = "Evidence";
        evidenceButton.addEventListener("click", () => openEvidence(item.verification_case.id, item.verification_case.reference));
        evidenceCell.append(evidenceButton);
      } else evidenceCell.textContent = "—";
      if (item.verification_case && payload.data.capabilities?.verification_access) {
        const decisionButton = document.createElement("button"); decisionButton.type = "button"; decisionButton.className = "admin-button admin-button--secondary"; decisionButton.textContent = "Decision";
        decisionButton.addEventListener("click", () => openDecision(item.verification_case.id, item.verification_case.reference)); caseCell.append(document.createTextNode(" "), decisionButton);
      }
      if (item.supplier_status === "active" && item.verification_status === "verified" && item.agreement_status === "signed") {
        const teamButton = document.createElement("button"); teamButton.type = "button"; teamButton.className = "admin-button admin-button--secondary"; teamButton.textContent = "Team";
        teamButton.addEventListener("click", () => openSupplierTeam(item.id, item.legal_name || item.reference));
        caseCell.append(document.createTextNode(" "), teamButton);
      }
      const agreementButton = document.createElement("button"); agreementButton.type = "button"; agreementButton.className = "admin-button admin-button--secondary"; agreementButton.textContent = "Agreement"; agreementButton.addEventListener("click", () => openSupplierAgreement(item.id, item.legal_business_name || item.supplier_reference)); caseCell.append(document.createTextNode(" "), agreementButton);
      tr.append(supplier, typeCountry, state(item.verification_status), state(item.agreement_status), state(item.supplier_status), caseCell, evidenceCell);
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

const evidencePanel = document.querySelector("#supplier-evidence-panel");
const evidenceStatus = document.querySelector("#supplier-evidence-status");
const evidenceList = document.querySelector("#supplier-evidence-list");
const evidenceUpload = document.querySelector("#supplier-evidence-upload");
const evidenceFile = document.querySelector("#supplier-evidence-file");
const evidenceType = document.querySelector("#supplier-evidence-type");
function announceEvidence(message, kind = "info") {
  evidenceStatus.textContent = message; evidenceStatus.dataset.kind = kind; evidenceStatus.hidden = !message;
}
async function openEvidence(caseId, reference) {
  activeEvidenceCaseId = caseId;
  document.querySelector("#supplier-evidence-heading").textContent = "Supplier verification evidence";
  document.querySelector("#supplier-evidence-case").textContent = reference + " · Case " + caseId;
  evidencePanel.hidden = false; evidencePanel.scrollIntoView({ behavior: "smooth", block: "start" });
  await loadEvidence();
}
async function loadEvidence() {
  if (!activeEvidenceCaseId) return;
  announceEvidence("Loading private evidence records…");
  try {
    const url = new URL("/functions/v1/admin-supplier-verification-evidence", config.supabaseUrl);
    url.searchParams.set("caseId", activeEvidenceCaseId);
    const response = await fetch(url.href, {
      headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The evidence service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !Array.isArray(payload?.data?.evidence)) {
      throw new Error(payload?.message || "Supplier evidence could not be loaded.");
    }
    evidenceCapabilities = payload.data.capabilities || { upload: false, review: false };
    evidenceUpload.hidden = !evidenceCapabilities.upload;
    evidenceList.replaceChildren();
    if (!payload.data.evidence.length) {
      const empty = document.createElement("p"); empty.className = "admin-footnote";
      empty.textContent = "No evidence has been uploaded for this case yet."; evidenceList.append(empty);
    }
    for (const item of payload.data.evidence) {
      const card = document.createElement("article"); card.className = "supplier-evidence-item";
      const heading = document.createElement("div"); heading.className = "supplier-evidence-item__heading";
      const name = document.createElement("strong"); name.textContent = item.fileName;
      const state = document.createElement("span"); state.className = "supplier-state"; state.dataset.state = item.status; state.textContent = item.status.replaceAll("_", " ");
      heading.append(name, state); card.append(heading);
      const meta = document.createElement("p"); meta.textContent =
        String(item.evidenceType).replaceAll("_", " ") + " · " + item.mimeType + " · " +
        Math.ceil(item.fileSizeBytes / 1024) + " KB · Uploaded " + new Date(item.createdAt).toLocaleString();
      card.append(meta);
      if (item.downloadUrl) {
        const link = document.createElement("a"); link.href = item.downloadUrl; link.target = "_blank";
        link.rel = "noopener noreferrer"; link.textContent = "Open secure download link (expires in 60 seconds)";
        card.append(link);
      } else {
        const unavailable = document.createElement("p"); unavailable.textContent = "A secure download link is temporarily unavailable."; card.append(unavailable);
      }
      if (item.reviewNote) { const note = document.createElement("p"); note.textContent = "Review note: " + item.reviewNote; card.append(note); }
      if (evidenceCapabilities.review && item.status === "submitted") {
        const review = document.createElement("div"); review.className = "supplier-evidence-review";
        const note = document.createElement("textarea"); note.rows = 2; note.maxLength = 1000;
        note.placeholder = "Private review note (optional)";
        const accept = document.createElement("button"); accept.type = "button"; accept.className = "admin-button admin-button--primary"; accept.textContent = "Accept evidence";
        const reject = document.createElement("button"); reject.type = "button"; reject.className = "admin-button admin-button--secondary"; reject.textContent = "Reject evidence";
        accept.addEventListener("click", () => reviewEvidence(item.id, "accepted", note.value, accept, reject));
        reject.addEventListener("click", () => reviewEvidence(item.id, "rejected", note.value, accept, reject));
        review.append(note, accept, reject); card.append(review);
      }
      evidenceList.append(card);
    }
    announceEvidence("Evidence records loaded. File access is private and time-limited.");
  } catch (error) {
    announceEvidence(error instanceof Error ? error.message : "Supplier evidence could not be loaded.", "error");
  }
}
async function reviewEvidence(evidenceId, decision, reviewNote, acceptButton, rejectButton) {
  acceptButton.disabled = true; rejectButton.disabled = true; announceEvidence("Recording independent evidence review…");
  try {
    const response = await fetch(new URL("/functions/v1/admin-supplier-verification-evidence", config.supabaseUrl), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + await getToken(), "Content-Type": "application/json",
        Accept: "application/json", "X-Rewario-Action": "review",
      },
      body: JSON.stringify({ evidenceId, decision, reviewNote: reviewNote.trim() }),
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The evidence review service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "The evidence review could not be saved.");
    announceEvidence("Evidence " + decision + " recorded. Supplier verification and activation remain separate decisions.");
    await loadEvidence();
  } catch (error) {
    announceEvidence(error instanceof Error ? error.message : "Evidence review failed.", "error");
    acceptButton.disabled = false; rejectButton.disabled = false;
  }
}
evidenceUpload.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = evidenceFile.files?.[0], submit = document.querySelector("#supplier-evidence-submit");
  if (!file || !activeEvidenceCaseId) { announceEvidence("Choose a file and verification case first.", "error"); return; }
  if (file.size < 1 || file.size > 10 * 1024 * 1024 || !["application/pdf","image/jpeg","image/png","image/webp"].includes(file.type)) {
    announceEvidence("Choose a valid PDF, JPEG, PNG or WebP file no larger than 10 MB.", "error"); return;
  }
  const uploadFingerprint = JSON.stringify({
    caseId: activeEvidenceCaseId, evidenceType: evidenceType.value,
    name: file.name, size: file.size, type: file.type, lastModified: file.lastModified,
  });
  if (uploadFingerprint !== evidenceUploadFingerprint) {
    evidenceUploadFingerprint = uploadFingerprint;
    evidenceUploadKey = crypto.randomUUID();
  }
  submit.disabled = true; announceEvidence("Uploading and verifying the evidence file…");
  try {
    const response = await fetch(new URL("/functions/v1/admin-supplier-verification-evidence", config.supabaseUrl), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + await getToken(), "Content-Type": file.type,
        Accept: "application/json", "X-Rewario-Action": "upload",
        "X-Verification-Case-Id": activeEvidenceCaseId, "X-Evidence-Type": evidenceType.value,
        "X-File-Name": encodeURIComponent(file.name), "Idempotency-Key": evidenceUploadKey,
      },
      body: file, cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The evidence upload service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "Supplier evidence upload failed.");
    evidenceUpload.reset(); evidenceUploadKey = ""; evidenceUploadFingerprint = ""; announceEvidence("Evidence securely uploaded. It is awaiting independent review.");
    await loadEvidence();
  } catch (error) {
    announceEvidence(error instanceof Error ? error.message : "Supplier evidence upload failed.", "error");
  } finally { submit.disabled = false; }
});
document.querySelector("#supplier-evidence-close").addEventListener("click", () => {
  evidencePanel.hidden = true; activeEvidenceCaseId = ""; evidenceList.replaceChildren();
});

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


const decisionPanel = document.querySelector("#supplier-decision-panel");
const decisionStatus = document.querySelector("#supplier-decision-status");
const decisionForm = document.querySelector("#supplier-decision-proposal");
const decisionProposals = document.querySelector("#supplier-decision-proposals");
let activeDecisionCaseId = "", decisionCapabilities = { canPropose: false, canApprove: false };
function announceDecision(message, kind = "info") {
  decisionStatus.textContent = message; decisionStatus.dataset.kind = kind; decisionStatus.hidden = !message;
}
async function openDecision(caseId, reference) {
  activeDecisionCaseId = caseId;
  document.querySelector("#supplier-decision-case").textContent = reference + " · Case " + caseId;
  decisionPanel.hidden = false; decisionPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  await loadDecision();
}
async function loadDecision() {
  if (!activeDecisionCaseId) return;
  announceDecision("Loading decision history…");
  try {
    const url = new URL("/functions/v1/admin-supplier-verification-decisions", config.supabaseUrl);
    url.searchParams.set("caseId", activeDecisionCaseId);
    const response = await fetch(url.href, { headers: { Authorization: "Bearer " + await getToken(), Accept: "application/json" }, cache: "no-store", credentials: "omit", redirect: "error" });
    const payload = await response.json();
    if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "Decision history could not be loaded.");
    decisionCapabilities = payload.data.capabilities || { canPropose: false, canApprove: false };
    decisionForm.hidden = !decisionCapabilities.canPropose || payload.data.verificationCase.case_status !== "under_review";
    decisionProposals.replaceChildren();
    if (!payload.data.proposals.length) {
      const empty = document.createElement("p"); empty.className = "admin-footnote"; empty.textContent = "No decision proposals yet. Evidence must be reviewed before a verification recommendation can be submitted."; decisionProposals.append(empty);
    }
    for (const proposal of payload.data.proposals) {
      const card = document.createElement("article"); card.className = "supplier-evidence-item";
      const heading = document.createElement("div"); heading.className = "supplier-evidence-item__heading";
      const title = document.createElement("strong"); title.textContent = proposal.proposal_reference + " · " + proposal.proposed_outcome;
      const state = document.createElement("span"); state.className = "supplier-state"; state.dataset.state = proposal.proposal_status; state.textContent = proposal.proposal_status.replaceAll("_"," ");
      heading.append(title,state);
      const summary = document.createElement("p"); summary.textContent = proposal.decision_summary;
      const meta = document.createElement("p"); meta.className = "admin-footnote"; meta.textContent = "Reason: " + proposal.reason_code.replaceAll("_"," ") + " · Maker: " + proposal.proposed_by_admin_user_id;
      card.append(heading,summary,meta);
      if (proposal.proposal_status === "pending" && decisionCapabilities.canApprove) {
        const note = document.createElement("textarea"); note.rows = 2; note.maxLength = 1000; note.placeholder = "Optional checker note; required when returning";
        const actions = document.createElement("div"); actions.className = "supplier-form-actions";
        const approve = document.createElement("button"); approve.type = "button"; approve.className = "admin-button admin-button--primary"; approve.textContent = "Approve decision";
        const back = document.createElement("button"); back.type = "button"; back.className = "admin-button admin-button--secondary"; back.textContent = "Return for further review";
        approve.addEventListener("click", () => reviewDecision(proposal.id,"approve",note.value,approve,back));
        back.addEventListener("click", () => reviewDecision(proposal.id,"return",note.value,approve,back));
        actions.append(approve,back); card.append(note,actions);
      }
      decisionProposals.append(card);
    }
    announceDecision("Decision history loaded. Verification approval does not sign an agreement or activate the supplier.");
  } catch (error) { announceDecision(error instanceof Error ? error.message : "Decision history unavailable.", "error"); }
}
async function reviewDecision(proposalId, action, note, approveButton, returnButton) {
  approveButton.disabled = true; returnButton.disabled = true; announceDecision("Recording independent checker decision…");
  try {
    const response = await fetch(new URL("/functions/v1/admin-supplier-verification-decisions",config.supabaseUrl), {
      method:"POST", headers:{Authorization:"Bearer "+await getToken(),"Content-Type":"application/json","X-Rewario-Action":"review",Accept:"application/json"},
      body:JSON.stringify({proposalId,action,note}),cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok||payload?.success!==true) throw new Error(payload?.message||"Decision review failed.");
    announceDecision("Independent verification decision recorded. Agreement and activation remain separate.");
    await loadDecision(); offset=0; await load(false);
  } catch(error) { announceDecision(error instanceof Error?error.message:"Decision review failed.","error"); approveButton.disabled=false; returnButton.disabled=false; }
}
decisionForm.addEventListener("submit",async event=>{
  event.preventDefault();
  const submit=document.querySelector("#supplier-decision-submit");
  const body={caseId:activeDecisionCaseId,idempotencyKey:crypto.randomUUID(),outcome:document.querySelector("#supplier-decision-outcome").value,
    reasonCode:document.querySelector("#supplier-decision-reason").value,summary:document.querySelector("#supplier-decision-summary").value.trim()};
  submit.disabled=true; announceDecision("Submitting decision proposal for independent checking…");
  try {
    const response=await fetch(new URL("/functions/v1/admin-supplier-verification-decisions",config.supabaseUrl),{
      method:"POST",headers:{Authorization:"Bearer "+await getToken(),"Content-Type":"application/json","X-Rewario-Action":"propose",Accept:"application/json"},
      body:JSON.stringify(body),cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok||payload?.success!==true) throw new Error(payload?.message||"Decision proposal failed.");
    decisionForm.reset(); announceDecision("Proposal submitted. A different authorised checker must approve it."); await loadDecision();
  } catch(error) { announceDecision(error instanceof Error?error.message:"Decision proposal failed.","error"); }
  finally { submit.disabled=false; }
});
document.querySelector("#supplier-decision-close").addEventListener("click",()=>{decisionPanel.hidden=true;activeDecisionCaseId="";decisionProposals.replaceChildren();});


const supplierAgreementPanel = document.querySelector("#supplier-agreement-panel");
const supplierAgreementStatus = document.querySelector("#supplier-agreement-status");
const supplierAgreementIssueForm = document.querySelector("#supplier-agreement-issue-form");
const supplierAgreementSignedForm = document.querySelector("#supplier-agreement-signed-form");
const supplierAgreementList = document.querySelector("#supplier-agreement-list");
let activeAgreementSupplierId = "", issuedAgreementKey = "", issuedAgreementFingerprint = "", signedAgreementKey = "", signedAgreementFingerprint = "";
function announceSupplierAgreement(message, kind="info") {
  supplierAgreementStatus.textContent=message; supplierAgreementStatus.dataset.kind=kind; supplierAgreementStatus.hidden=!message;
}
async function supplierAgreementRequest(action, body) {
  const response=await fetch(new URL("/functions/v1/admin-supplier-agreements",config.supabaseUrl),{
    method:"POST",headers:{Authorization:"Bearer "+await getToken(),"Content-Type":"application/json","X-Rewario-Action":action,Accept:"application/json"},
    body:JSON.stringify(body),cache:"no-store",credentials:"omit",redirect:"error"
  });
  const result=await response.json();
  if(!response.ok||result?.success!==true) throw new Error(result?.message||"Supplier agreement action failed.");
  return result;
}
async function openSupplierAgreement(supplierId,label) {
  activeAgreementSupplierId=supplierId;
  document.querySelector("#supplier-agreement-summary").textContent=label+" · "+supplierId;
  supplierAgreementPanel.hidden=false; supplierAgreementPanel.scrollIntoView({behavior:"smooth",block:"start"});
  await loadSupplierAgreements();
}
async function loadSupplierAgreements() {
  if(!activeAgreementSupplierId)return;
  announceSupplierAgreement("Loading private supplier agreement records…");
  try {
    const url=new URL("/functions/v1/admin-supplier-agreements",config.supabaseUrl);url.searchParams.set("supplierId",activeAgreementSupplierId);
    const response=await fetch(url.href,{headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json"},cache:"no-store",credentials:"omit",redirect:"error"});
    const payload=await response.json();if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Agreement register unavailable.");
    const data=payload.data, caps=data.capabilities||{};
    supplierAgreementIssueForm.hidden=!caps.canManage||data.supplier.verificationStatus!=="verified"||!["pending","inactive"].includes(data.supplier.supplierStatus)||!["not_signed","expired"].includes(data.supplier.agreementStatus);
    supplierAgreementSignedForm.hidden=!caps.canManage;
    const select=document.querySelector("#supplier-agreement-signed-target");select.replaceChildren();
    for(const a of data.agreements.filter(x=>x.status==="issued")){const option=document.createElement("option");option.value=a.id;option.textContent=a.reference+" · "+a.version;select.append(option);}
    supplierAgreementSignedForm.hidden=supplierAgreementSignedForm.hidden||select.options.length===0;
    supplierAgreementList.replaceChildren();
    if(!data.agreements.length){const p=document.createElement("p");p.textContent="No supplier agreements recorded.";supplierAgreementList.append(p);}
    for(const a of data.agreements){
      const card=document.createElement("article");card.className="supplier-evidence-item";
      const heading=document.createElement("div");heading.className="supplier-evidence-item__heading";
      const title=document.createElement("strong");title.textContent=a.reference+" · "+a.version;
      const state=document.createElement("span");state.className="supplier-state";state.dataset.state=a.status;state.textContent=a.status.replaceAll("_"," ");
      heading.append(title,state);
      const meta=document.createElement("p");meta.textContent="Issued "+new Date(a.issuedAt).toLocaleDateString()+" · Expiry "+(a.expiresAt?new Date(a.expiresAt).toLocaleDateString():"Not specified")+(a.signerName?" · Signatory "+a.signerName:"");
      card.append(heading,meta);
      if(a.issuedDownloadUrl){const link=document.createElement("a");link.href=a.issuedDownloadUrl;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Download issued PDF (60-second link)";card.append(link);}
      if(a.signedDownloadUrl){const link=document.createElement("a");link.href=a.signedDownloadUrl;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Download signed PDF (60-second link)";card.append(link);}
      const actions=document.createElement("div");actions.className="supplier-form-actions";
      const addAction=(label,action,body,allowed)=>{if(!allowed)return;const b=document.createElement("button");b.type="button";b.className="admin-button admin-button--secondary";b.textContent=label;b.addEventListener("click",async()=>{try{const note=document.querySelector("#supplier-agreement-note").value.trim();if(["verify-signed","terminate"].includes(action)&&note.length<10){announceSupplierAgreement("Enter a reason of at least 10 characters first.","error");return;}await supplierAgreementRequest(action,body(note));announceSupplierAgreement("Supplier agreement action recorded. Refreshing the register.");await loadSupplierAgreements();offset=0;await load(false);}catch(e){announceSupplierAgreement(e instanceof Error?e.message:"Agreement action failed.","error");}});actions.append(b);};
      addAction("Verify signed copy","verify-signed",note=>({agreementId:a.id,note}),caps.canVerify&&a.status==="signed_copy_received");
      addAction("Activate supplier","activate",()=>({supplierId:activeAgreementSupplierId}),caps.canActivate&&a.status==="signed"&&data.supplier.supplierStatus!=="active");
      addAction("Expire agreement","expire",()=>({agreementId:a.id}),caps.canManage&&a.status!=="expired"&&a.expiresAt&&Date.parse(a.expiresAt)<=Date.now());
      addAction("Terminate agreement","terminate",note=>({agreementId:a.id,note}),caps.canTerminate&&["issued","signed_copy_received","signed"].includes(a.status));
      card.append(actions);supplierAgreementList.append(card);
    }
    announceSupplierAgreement("Private agreement history loaded. Supplier activation remains separately controlled.");
  }catch(e){announceSupplierAgreement(e instanceof Error?e.message:"Supplier agreement history unavailable.","error");}
}
async function uploadSupplierAgreement(kind,form) {
  const issued=kind==="issued_document",file=document.querySelector(issued?"#supplier-agreement-issued-file":"#supplier-agreement-signed-file").files?.[0];
  if(!file||file.size<1||file.size>15*1024*1024){announceSupplierAgreement("Choose a PDF no larger than 15 MB.","error");return;}
  const meta=issued?{supplierId:activeAgreementSupplierId,version:document.querySelector("#supplier-agreement-version").value.trim(),template:document.querySelector("#supplier-agreement-template").value.trim(),expiry:document.querySelector("#supplier-agreement-expiry").value,fileName:file.name,size:file.size,modified:file.lastModified}:{supplierId:activeAgreementSupplierId,agreementId:document.querySelector("#supplier-agreement-signed-target").value,signerName:document.querySelector("#supplier-agreement-signer-name").value.trim(),signerTitle:document.querySelector("#supplier-agreement-signer-title").value.trim(),signerEmail:document.querySelector("#supplier-agreement-signer-email").value.trim().toLowerCase(),signedOn:document.querySelector("#supplier-agreement-signed-on").value,authority:document.querySelector("#supplier-agreement-authority").checked,fileName:file.name,size:file.size,modified:file.lastModified};
  const fingerprint=JSON.stringify(meta);let key;
  if(issued){if(!issuedAgreementKey||issuedAgreementFingerprint!==fingerprint){issuedAgreementKey=crypto.randomUUID();issuedAgreementFingerprint=fingerprint;}key=issuedAgreementKey;}
  else{if(!signedAgreementKey||signedAgreementFingerprint!==fingerprint){signedAgreementKey=crypto.randomUUID();signedAgreementFingerprint=fingerprint;}key=signedAgreementKey;}
  const button=form.querySelector('button[type="submit"]');button.disabled=true;announceSupplierAgreement("Validating and securely uploading agreement PDF…");
  try{
    const headers={Authorization:"Bearer "+await getToken(),"Content-Type":"application/pdf","X-Rewario-Action":issued?"upload-issued":"upload-signed","X-Supplier-Id":activeAgreementSupplierId,"X-File-Name":encodeURIComponent(file.name),"Idempotency-Key":key,Accept:"application/json"};
    if(issued){headers["X-Agreement-Version"]=meta.version;headers["X-Template-Reference"]=meta.template;if(meta.expiry){const [y,m,d]=meta.expiry.split("-").map(Number);headers["X-Agreement-Expires-At"]=new Date(y,m-1,d,23,59,59).toISOString();}}
    else{headers["X-Agreement-Id"]=meta.agreementId;headers["X-Signer-Name"]=meta.signerName;headers["X-Signer-Title"]=meta.signerTitle;headers["X-Signer-Email"]=meta.signerEmail;headers["X-Signed-On"]=meta.signedOn;headers["X-Signer-Authority-Confirmed"]=meta.authority?"true":"false";}
    const response=await fetch(new URL("/functions/v1/admin-supplier-agreements",config.supabaseUrl),{method:"POST",headers,body:file,cache:"no-store",credentials:"omit",redirect:"error"});
    const payload=await response.json();if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Agreement upload failed.");
    if(issued){issuedAgreementKey="";issuedAgreementFingerprint="";}else{signedAgreementKey="";signedAgreementFingerprint="";}
    form.reset();announceSupplierAgreement(payload.message||"Agreement document recorded.");await loadSupplierAgreements();
  }catch(e){announceSupplierAgreement(e instanceof Error?e.message:"Agreement upload failed. Retry with the same file and details.","error");}
  finally{button.disabled=false;}
}
supplierAgreementIssueForm.addEventListener("submit",e=>{e.preventDefault();uploadSupplierAgreement("issued_document",supplierAgreementIssueForm);});
supplierAgreementSignedForm.addEventListener("submit",e=>{e.preventDefault();uploadSupplierAgreement("signed_copy",supplierAgreementSignedForm);});
document.querySelector("#supplier-agreement-refresh").addEventListener("click",loadSupplierAgreements);
document.querySelector("#supplier-agreement-close").addEventListener("click",()=>{supplierAgreementPanel.hidden=true;activeAgreementSupplierId="";supplierAgreementList.replaceChildren();});

const supplierTeamPanel=document.querySelector("#supplier-team-panel");
const supplierTeamStatus=document.querySelector("#supplier-team-status");
const supplierTeamMembers=document.querySelector("#supplier-team-members");
const supplierTeamInvitations=document.querySelector("#supplier-team-invitations");
let activeTeamSupplierId="";
function announceSupplierTeam(message,kind="info"){supplierTeamStatus.textContent=message;supplierTeamStatus.dataset.kind=kind;supplierTeamStatus.hidden=!message;}
async function supplierTeamApi(method,body){
 const response=await fetch(new URL("/functions/v1/admin-supplier-memberships"+(method==="GET"?"?supplierId="+encodeURIComponent(activeTeamSupplierId):""),config.supabaseUrl),{
  method,headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json",...(body?{"Content-Type":"application/json"}:{})},
  ...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"
 });
 const payload=await response.json();if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier team request failed.");return payload.data;
}
async function openSupplierTeam(supplierId,label){
 activeTeamSupplierId=supplierId;document.querySelector("#supplier-team-summary").textContent=label+" · "+supplierId;
 supplierTeamPanel.hidden=false;supplierTeamPanel.scrollIntoView({behavior:"smooth",block:"start"});await loadSupplierTeam();
}
async function loadSupplierTeam(){
 if(!activeTeamSupplierId)return;announceSupplierTeam("Loading private supplier team records…");
 try{
  const data=await supplierTeamApi("GET");supplierTeamMembers.replaceChildren();supplierTeamInvitations.replaceChildren();
  for(const member of data.memberships||[]){const card=document.createElement("article");card.className="supplier-evidence-item";const title=document.createElement("strong");title.textContent=member.member_email||member.user_id;const meta=document.createElement("p");meta.textContent=member.member_role.replaceAll("_"," ")+" · "+member.membership_status;card.append(title,meta);supplierTeamMembers.append(card);}
  for(const invite of data.invitations||[]){const card=document.createElement("article");card.className="supplier-evidence-item";const title=document.createElement("strong");title.textContent=invite.target_email;const meta=document.createElement("p");meta.textContent=invite.invitation_reference+" · "+invite.member_role+" · "+invite.invitation_status;card.append(title,meta);
   if(invite.invitation_status==="pending"){const revoke=document.createElement("button");revoke.type="button";revoke.className="admin-button admin-button--secondary";revoke.textContent="Revoke invitation";revoke.addEventListener("click",async()=>{revoke.disabled=true;try{await supplierTeamApi("POST",{action:"revoke_invitation",invitationId:invite.id});announceSupplierTeam("Invitation revoked.");await loadSupplierTeam();}catch(e){announceSupplierTeam(e.message||"Could not revoke invitation.","error");revoke.disabled=false;}});card.append(revoke);}supplierTeamInvitations.append(card);
  }
  if(!supplierTeamMembers.children.length){const p=document.createElement("p");p.textContent="No active supplier members.";supplierTeamMembers.append(p);}
  if(!supplierTeamInvitations.children.length){const p=document.createElement("p");p.textContent="No supplier invitations.";supplierTeamInvitations.append(p);}
  announceSupplierTeam("Supplier team register loaded. The initial owner invitation is restricted to a verified, active and contracted supplier.");
 }catch(e){announceSupplierTeam(e instanceof Error?e.message:"Supplier team register unavailable.","error");}
}
document.querySelector("#supplier-owner-invite-form").addEventListener("submit",async event=>{
 event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;announceSupplierTeam("Creating initial supplier owner invitation…");
 try{const data=await supplierTeamApi("POST",{action:"create_invitation",supplierId:activeTeamSupplierId,email:document.querySelector("#supplier-owner-email").value.trim().toLowerCase(),role:"owner",canManageProducts:true,canManageInventory:true,canManagePrices:true,canManageStaff:true});
  document.querySelector("#supplier-team-token").value=data.invitationToken;document.querySelector("#supplier-team-token-panel").hidden=false;form.reset();announceSupplierTeam(data.delivery);await loadSupplierTeam();
 }catch(e){announceSupplierTeam(e instanceof Error?e.message:"Supplier owner invitation failed.","error");}finally{button.disabled=false;}
});
document.querySelector("#supplier-team-copy").addEventListener("click",async()=>{const token=document.querySelector("#supplier-team-token").value;try{await navigator.clipboard.writeText(token);announceSupplierTeam("Invitation token copied. Send it only to the intended supplier owner.");}catch{const input=document.querySelector("#supplier-team-token");input.focus();input.select();announceSupplierTeam("Select and copy the invitation token manually.");}});
document.querySelector("#supplier-team-token-close").addEventListener("click",()=>{document.querySelector("#supplier-team-token").value="";document.querySelector("#supplier-team-token-panel").hidden=true;});
document.querySelector("#supplier-team-close").addEventListener("click",()=>{supplierTeamPanel.hidden=true;activeTeamSupplierId="";supplierTeamMembers.replaceChildren();supplierTeamInvitations.replaceChildren();});
document.querySelector("#supplier-team-refresh").addEventListener("click",loadSupplierTeam);


const supplierCataloguePanel=document.querySelector("#supplier-catalogue-review-panel");
const supplierCatalogueReviewStatus=document.querySelector("#supplier-catalogue-review-status");
const supplierOfferReviewList=document.querySelector("#supplier-offer-review-list");
const supplierProductReviewList=document.querySelector("#supplier-product-review-list");
const supplierChangeReviewList=document.querySelector("#supplier-change-review-list");
let supplierReviewBusy=false;
function supplierReviewMoney(minor,code,currencies){const currency=(currencies||[]).find(item=>item.currency_code===code);const exponent=Number(currency?.minor_unit_exponent??2);try{return new Intl.NumberFormat("en-NG",{style:"currency",currency:code,minimumFractionDigits:exponent,maximumFractionDigits:exponent}).format(Number(BigInt(String(minor)))/10**exponent);}catch{return code+" —";}}
function supplierReviewMessage(value,kind="info"){supplierCatalogueReviewStatus.textContent=value;supplierCatalogueReviewStatus.dataset.kind=kind;}
function supplierReviewCard(title,meta){
 const card=document.createElement("article");card.className="supplier-catalogue-review-card";
 const heading=document.createElement("div");heading.className="supplier-catalogue-review-heading";
 const name=document.createElement("strong");name.textContent=title;
 const detail=document.createElement("p");detail.textContent=meta;
 heading.append(name);card.append(heading,detail);return card;
}
function supplierReviewActions(card,action,targetId,categorySelect=null){
 const note=document.createElement("textarea");note.rows=2;note.maxLength=2000;note.placeholder="Review note (required when rejecting)";
 const actions=document.createElement("div");actions.className="supplier-catalogue-review-actions";
 for(const decision of ["approve","reject"]){
  const button=document.createElement("button");button.type="button";button.className=decision==="approve"?"admin-button admin-button--primary":"admin-button admin-button--secondary";button.textContent=decision==="approve"?"Approve":"Reject";
  button.addEventListener("click",async()=>{
   const reviewNote=note.value.trim();
   if(decision==="reject"&&reviewNote.length<5){supplierReviewMessage("Enter a clear rejection reason of at least five characters.","error");note.focus();return;}
   if(action==="review_product"&&decision==="approve"&&!categorySelect?.value){supplierReviewMessage("Select a Rewario category before approving this product proposal.","error");categorySelect?.focus();return;}
   button.disabled=true;
   try{
    const response=await fetch(new URL("/functions/v1/admin-supplier-catalogue",config.supabaseUrl),{
     method:"POST",headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json","Content-Type":"application/json"},
     body:JSON.stringify({action,target_id:targetId,decision,review_note:reviewNote||null,category_id:categorySelect?.value||null}),
     cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier catalogue decision could not be saved.");
    supplierReviewMessage("Decision recorded. The supplier queue has been refreshed.");
    await loadSupplierCatalogueReview();
   }catch(error){supplierReviewMessage(error instanceof Error?error.message:"Supplier review failed.","error");button.disabled=false;}
  });
  actions.append(button);
 }
 card.append(note,actions);
}
async function loadSupplierCatalogueReview(){
 if(supplierReviewBusy)return;supplierReviewBusy=true;
 supplierReviewMessage("Loading supplier offers and product proposals…");
 try{
  const response=await fetch(new URL("/functions/v1/admin-supplier-catalogue",config.supabaseUrl),{
   headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json"},cache:"no-store",credentials:"omit",redirect:"error"
  });
  const payload=await response.json();
  if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier catalogue review access is unavailable.");
  const data=payload.data,supplierMap=new Map((data.suppliers||[]).map(x=>[x.id,x])),productMap=new Map((data.products||[]).map(x=>[x.id,x])),offerMap=new Map((data.referenced_offers||[]).map(x=>[x.id,x]));
  supplierCataloguePanel.hidden=false;
  supplierOfferReviewList.replaceChildren();
  for(const offer of data.offers||[]){
   const supplier=supplierMap.get(offer.supplier_id),product=productMap.get(offer.product_id);
   const card=supplierReviewCard(offer.offer_reference,(supplier?.trading_name||supplier?.legal_business_name||supplier?.supplier_reference||"Supplier")+" · "+(product?.product_name||"Product")+" · "+supplierReviewMoney(offer.supplier_price_minor,offer.currency_code,data.currencies)+" · "+String(offer.stock_status).replaceAll("_"," ")+" · MOQ "+offer.minimum_order_quantity);
   supplierReviewActions(card,"review_offer",offer.id);supplierOfferReviewList.append(card);
  }
  if(!supplierOfferReviewList.children.length)supplierOfferReviewList.textContent="No supplier offers are awaiting review.";
  supplierProductReviewList.replaceChildren();
  for(const item of data.submissions||[]){
   const supplier=supplierMap.get(item.supplier_id);
   const card=supplierReviewCard(item.submission_reference,(supplier?.trading_name||supplier?.legal_business_name||"Supplier")+" · "+item.proposed_product_name+" · "+String(item.proposed_product_type).replaceAll("_"," ")+" · "+(item.proposed_brand_name||"No brand supplied"));
   const category=document.createElement("select");category.setAttribute("aria-label","Rewario product category");
   category.append(new Option("Choose Rewario category", ""));
   for(const itemCategory of data.categories||[]){const option=new Option(itemCategory.category_name,itemCategory.id);if(itemCategory.id===item.proposed_category_id)option.selected=true;category.append(option);}
   card.append(category);supplierReviewActions(card,"review_product",item.id,category);supplierProductReviewList.append(card);
  }
  if(!supplierProductReviewList.children.length)supplierProductReviewList.textContent="No new product proposals are awaiting review.";
  supplierChangeReviewList.replaceChildren();
  for(const request of data.change_requests||[]){
   const supplier=supplierMap.get(request.supplier_id),offer=offerMap.get(request.offer_id);
   const changes=Object.entries(request.proposed_changes||{}).map(([key,value])=>key.replaceAll("_"," ")+": "+(key==="supplier_price_minor"?supplierReviewMoney(value,offer?.currency_code||"NGN",data.currencies):String(value??"not specified"))).join(" · ");
   const card=supplierReviewCard(request.request_reference,(supplier?.trading_name||supplier?.legal_business_name||"Supplier")+" · "+(offer?.offer_reference||"Offer")+" · "+changes);
   supplierReviewActions(card,"review_change",request.id);supplierChangeReviewList.append(card);
  }
  if(!supplierChangeReviewList.children.length)supplierChangeReviewList.textContent="No supplier price or stock updates are awaiting review.";
  supplierReviewMessage("Supplier catalogue review queue loaded.");
 }catch(error){
  supplierCataloguePanel.hidden=true;
  supplierReviewMessage(error instanceof Error?error.message:"Supplier catalogue review queue could not be loaded.","error");
 }finally{supplierReviewBusy=false;}
}
document.querySelector("#supplier-catalogue-review-refresh")?.addEventListener("click",loadSupplierCatalogueReview);
await loadSupplierCatalogueReview();

const supplierFinancePanel=document.querySelector("#supplier-finance-panel");
const supplierFinanceStatus=document.querySelector("#supplier-finance-status");
const supplierFinanceInvoices=document.querySelector("#supplier-finance-invoices");
const supplierFinancePayments=document.querySelector("#supplier-finance-payments");
let supplierFinanceBusy=false;
function financeCurrencyMeta(code,currencies){return (currencies||[]).find(x=>x.currency_code===code)||{minor_unit_exponent:2};}
function financeMoney(minor,code,currencies){
 const exponent=Number(financeCurrencyMeta(code,currencies).minor_unit_exponent??2);
 try{return new Intl.NumberFormat("en-NG",{style:"currency",currency:code,minimumFractionDigits:exponent,maximumFractionDigits:exponent}).format(Number(BigInt(String(minor)))/10**exponent);}
 catch{return code+" "+String(minor);}
}
function financeMessage(message,kind="info"){supplierFinanceStatus.textContent=message;supplierFinanceStatus.dataset.kind=kind;}
async function financeRequest(body){
 const response=await fetch(new URL("/functions/v1/admin-supplier-finance",config.supabaseUrl),{
  method:body?"POST":"GET",headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json",...(body?{"Content-Type":"application/json"}:{})},
  ...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"
 });
 let payload;try{payload=await response.json();}catch{throw new Error("The finance service returned an unreadable response.");}
 if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier finance request failed.");
 return payload.data;
}
function financeCard(title,detail){
 const card=document.createElement("article");card.className="supplier-catalogue-review-card";
 const heading=document.createElement("div");heading.className="supplier-catalogue-review-heading";
 const strong=document.createElement("strong");strong.textContent=title;
 const p=document.createElement("p");p.textContent=detail;
 heading.append(strong);card.append(heading,p);return card;
}
function financeIdempotency(){return crypto.randomUUID();}
async function financeSubmit(payload,button){
 button.disabled=true;
 try{await financeRequest({...payload,idempotency_key:financeIdempotency()});financeMessage("Finance action recorded. Queue refreshed.");await loadSupplierFinance();}
 catch(error){financeMessage(error instanceof Error?error.message:"Finance action failed.","error");button.disabled=false;}
}
async function financeReviewDocument(documentId,decision,note,button){
 button.disabled=true;
 try{
  const response=await fetch(new URL("/functions/v1/supplier-invoice-documents",config.supabaseUrl),{
   method:"POST",headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json","Content-Type":"application/json"},
   body:JSON.stringify({document_id:documentId,decision,note}),cache:"no-store",credentials:"omit",redirect:"error"
  });
  let payload;try{payload=await response.json()}catch{throw new Error("The invoice document service returned an unreadable response.");}
  if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Invoice document review failed.");
  financeMessage("Invoice document review recorded. Refreshing finance queue.");await loadSupplierFinance();
 }catch(error){financeMessage(error instanceof Error?error.message:"Invoice document review failed.","error");button.disabled=false;}
}
async function financeReviewPaymentEvidence(evidenceId,decision,note,button){
 button.disabled=true;
 try{const response=await fetch(new URL("/functions/v1/supplier-payment-evidence",config.supabaseUrl),{method:"POST",headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json","Content-Type":"application/json","X-Rewario-Action":"review"},body:JSON.stringify({evidence_id:evidenceId,decision,note}),cache:"no-store",credentials:"omit",redirect:"error"});let payload;try{payload=await response.json()}catch{throw new Error("The payment evidence service returned an unreadable response.");}if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Payment evidence review failed.");financeMessage("Payment evidence decision recorded. Refreshing queue.");await loadSupplierFinance();}
 catch(error){financeMessage(error instanceof Error?error.message:"Payment evidence review failed.","error");button.disabled=false;}
}
async function financeUploadPaymentEvidence(invoice,reference,minor,file,button){
 if(!file)throw new Error("Choose the payment receipt or evidence file.");
 const mime=file.type;if(!["application/pdf","image/jpeg","image/png","image/webp"].includes(mime)||file.size<8||file.size>10*1024*1024)throw new Error("Choose a PDF, JPEG, PNG or WebP file no larger than 10 MB.");
 button.disabled=true;
 try{const response=await fetch(new URL("/functions/v1/supplier-payment-evidence",config.supabaseUrl),{method:"POST",headers:{Authorization:"Bearer "+await getToken(),"X-Rewario-Action":"upload","X-Supplier-Id":invoice.supplier_id,"X-Invoice-Id":invoice.id,"X-External-Reference":reference,"X-Amount-Minor":minor,"X-File-Name":encodeURIComponent(file.name),"Content-Type":mime},body:file,cache:"no-store",credentials:"omit",redirect:"error"});let payload;try{payload=await response.json()}catch{throw new Error("The payment evidence service returned an unreadable response.");}if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Payment evidence upload failed.");financeMessage("Payment evidence uploaded. A different finance reviewer must verify it before payment can be recorded.");await loadSupplierFinance();}
 catch(error){financeMessage(error instanceof Error?error.message:"Payment evidence upload failed.","error");button.disabled=false;}
}
function financeRenderInvoice(invoice,data){
 const supplier=invoice.supplier||{},supplierName=supplier.trading_name||supplier.legal_business_name||supplier.supplier_reference||"Supplier";
 const orderReference=invoice.procurement_order?.procurement_reference||"Purchase order "+invoice.procurement_order_id;
 const card=financeCard(invoice.invoice_reference,supplierName+" · "+orderReference+" · Supplier invoice "+invoice.supplier_invoice_number+" · "+invoice.currency_code+" · "+String(invoice.invoice_status).replaceAll("_"," "));
 const due=document.createElement("p");due.textContent="Invoice date "+invoice.invoice_date+" · Due "+(invoice.due_date||"Not specified")+(invoice.invoice_note?" · Supplier note: "+invoice.invoice_note:"");card.append(due);
 const totals=document.createElement("p");
 totals.textContent="Invoice "+financeMoney(invoice.invoice_total_minor,invoice.currency_code,data.currencies)+" · Paid "+financeMoney(invoice.paid_minor,invoice.currency_code,data.currencies)+" · Outstanding "+financeMoney(invoice.outstanding_minor,invoice.currency_code,data.currencies)+" · Submitted "+invoice.invoice_date;
 card.append(totals);
 const docs=(data.documents||[]).filter(doc=>doc.invoice_id===invoice.id);
 const docsHeading=document.createElement("h4");docsHeading.textContent="Supporting invoice documents";card.append(docsHeading);
 if(!docs.length){const missing=document.createElement("p");missing.textContent="No supporting invoice PDF has been uploaded. Invoice approval is blocked until a PDF is verified.";card.append(missing);}
 for(const doc of docs){
  const line=document.createElement("div");line.className="supplier-evidence-list";
  const meta=document.createElement("p");meta.textContent=doc.document_reference+" · "+doc.original_file_name+" · "+Math.ceil(Number(doc.file_size_bytes)/1024)+" KB · "+doc.document_status.replaceAll("_"," ")+" · SHA-256 "+doc.sha256_hex;
  line.append(meta);
  if(doc.download_url){const link=document.createElement("a");link.href=doc.download_url;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Open private PDF (60-second link)";line.append(link);}
  if(doc.document_status==="pending_review"){
   const reviewNote=document.createElement("textarea");reviewNote.rows=2;reviewNote.maxLength=2000;reviewNote.placeholder="Verification note (required for rejection)";
   const actions=document.createElement("div");actions.className="supplier-catalogue-review-actions";
   for(const decision of ["verify","reject"]){const button=document.createElement("button");button.type="button";button.className=decision==="verify"?"admin-button admin-button--primary":"admin-button admin-button--secondary";button.textContent=decision==="verify"?"Verify PDF":"Reject PDF";
    button.addEventListener("click",()=>{const note=reviewNote.value.trim();if(decision==="reject"&&note.length<5){financeMessage("Enter a document rejection reason of at least five characters.","error");reviewNote.focus();return;}financeReviewDocument(doc.id,decision,note,button);});
    actions.append(button);
   }
   line.append(reviewNote,actions);
  }
  if(doc.review_note){const note=document.createElement("p");note.textContent="Reviewer note: "+doc.review_note;line.append(note);}
  card.append(line);
 }
 const evidence=(data.payment_evidence||[]).filter(item=>item.invoice_id===invoice.id);
 const evidenceHeading=document.createElement("h4");evidenceHeading.textContent="Private payment evidence";card.append(evidenceHeading);
 if(!evidence.length){const empty=document.createElement("p");empty.textContent="No payment evidence has been uploaded for this invoice.";card.append(empty);}
 for(const item of evidence){
  const line=document.createElement("div");line.className="supplier-evidence-list";
  const meta=document.createElement("p");meta.textContent=item.evidence_reference+" · "+item.original_file_name+" · "+item.external_reference+" · "+financeMoney(item.amount_minor,item.currency_code,data.currencies)+" · "+item.evidence_status.replaceAll("_"," ")+" · SHA-256 "+item.sha256_hex;line.append(meta);
  if(item.download_url){const link=document.createElement("a");link.href=item.download_url;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Open private evidence (60-second link)";line.append(link);}
  if(item.evidence_status==="pending_review"){
   const reviewNote=document.createElement("textarea");reviewNote.rows=2;reviewNote.maxLength=2000;reviewNote.placeholder="Review note (required for rejection)";
   const actions=document.createElement("div");actions.className="supplier-catalogue-review-actions";
   for(const decision of ["verify","reject"]){const button=document.createElement("button");button.type="button";button.className=decision==="verify"?"admin-button admin-button--primary":"admin-button admin-button--secondary";button.textContent=decision==="verify"?"Verify payment evidence":"Reject evidence";button.addEventListener("click",()=>{const note=reviewNote.value.trim();if(decision==="reject"&&note.length<5){financeMessage("Enter a rejection reason of at least five characters.","error");reviewNote.focus();return;}financeReviewPaymentEvidence(item.id,decision,note,button);});actions.append(button);}
   line.append(reviewNote,actions);
  }
  if(item.review_note){const note=document.createElement("p");note.textContent="Reviewer note: "+item.review_note;line.append(note);}
  card.append(line);
 }
 if(["approved","partially_paid"].includes(invoice.invoice_status)&&BigInt(String(invoice.outstanding_minor))>0n){
  const evidenceForm=document.createElement("form");evidenceForm.className="supplier-finance-payment-form";
  const exponent=Number(financeCurrencyMeta(invoice.currency_code,data.currencies).minor_unit_exponent??2);
  const evidenceRefLabel=document.createElement("label");evidenceRefLabel.textContent="External payment reference (must match payment record)";
  const evidenceRef=document.createElement("input");evidenceRef.required=true;evidenceRef.minLength=3;evidenceRef.maxLength=120;evidenceRefLabel.append(evidenceRef);
  const evidenceAmountLabel=document.createElement("label");evidenceAmountLabel.textContent="Evidence amount ("+invoice.currency_code+")";
  const evidenceAmount=document.createElement("input");evidenceAmount.type="number";evidenceAmount.min="0.01";evidenceAmount.step=exponent?("0."+"0".repeat(Math.max(0,exponent-1))+"1"):"1";evidenceAmount.max=String(Number(BigInt(invoice.outstanding_minor))/10**exponent);evidenceAmount.required=true;evidenceAmountLabel.append(evidenceAmount);
  const evidenceFileLabel=document.createElement("label");evidenceFileLabel.textContent="Bank receipt / payment evidence (PDF, JPEG, PNG or WebP; maximum 10 MB)";
  const evidenceFile=document.createElement("input");evidenceFile.type="file";evidenceFile.accept="application/pdf,image/jpeg,image/png,image/webp";evidenceFile.required=true;evidenceFileLabel.append(evidenceFile);
  const evidenceUpload=document.createElement("button");evidenceUpload.type="submit";evidenceUpload.className="admin-button admin-button--secondary";evidenceUpload.textContent="Upload private payment evidence";
  evidenceForm.append(evidenceRefLabel,evidenceAmountLabel,evidenceFileLabel,evidenceUpload);
  evidenceForm.addEventListener("submit",event=>{event.preventDefault();const parts=evidenceAmount.value.trim().split(".");if(parts.length>2||(parts[1]||"").length>exponent){financeMessage("Enter a valid evidence amount.","error");return;}const minor=(BigInt(parts[0]||"0")*10n**BigInt(exponent)+BigInt(((parts[1]||"")+"0".repeat(exponent)).slice(0,exponent)||"0")).toString();if(BigInt(minor)<=0n||BigInt(minor)>BigInt(invoice.outstanding_minor)){financeMessage("Evidence amount must not exceed the outstanding invoice balance.","error");return;}financeUploadPaymentEvidence(invoice,evidenceRef.value.trim(),minor,evidenceFile.files?.[0],evidenceUpload);});
  const evidenceHint=document.createElement("p");evidenceHint.textContent="Upload first. A different authorised finance reviewer must verify the evidence. Only then can the matching payment reference and amount be recorded in the settlement ledger.";
  evidenceForm.append(evidenceHint);card.append(evidenceForm);
 }
 if(["submitted","under_review"].includes(invoice.invoice_status)){
  const note=document.createElement("textarea");note.rows=2;note.maxLength=2000;note.placeholder="Review note (required for rejection)";
  const actions=document.createElement("div");actions.className="supplier-catalogue-review-actions";
  const documentsVerified=docs.length>0&&docs[0].document_status==="verified";
  for(const decision of ["approve","reject"]){const button=document.createElement("button");button.type="button";button.className=decision==="approve"?"admin-button admin-button--primary":"admin-button admin-button--secondary";button.textContent=decision==="approve"?"Approve invoice":"Reject invoice";
   if(decision==="approve"&&!documentsVerified){button.disabled=true;button.title="All supporting invoice PDFs must be verified first.";}
   button.addEventListener("click",()=>{const value=note.value.trim();if(decision==="reject"&&value.length<5){financeMessage("Enter a rejection reason of at least five characters.","error");note.focus();return;}financeSubmit({action:"review_invoice",invoice_id:invoice.id,decision,note:value},button);});
   actions.append(button);
  }
  card.append(note,actions);
 }else if(["approved","partially_paid"].includes(invoice.invoice_status)&&BigInt(String(invoice.outstanding_minor))>0n){
  const form=document.createElement("form");form.className="supplier-finance-payment-form";
  const exponent=Number(financeCurrencyMeta(invoice.currency_code,data.currencies).minor_unit_exponent??2);
  const amountLabel=document.createElement("label");amountLabel.textContent="Payment amount ("+invoice.currency_code+")";
  const amount=document.createElement("input");amount.type="number";amount.min="0.01";amount.step=exponent?("0."+"0".repeat(Math.max(0,exponent-1))+"1"):"1";amount.max=String(Number(BigInt(invoice.outstanding_minor))/10**exponent);amount.required=true;amount.inputMode="decimal";amountLabel.append(amount);
  const methodLabel=document.createElement("label");methodLabel.textContent="Payment method";
  const method=document.createElement("select");for(const [value,label] of [["bank_transfer","Bank transfer"],["cash","Cash"],["other","Other"]]){const option=new Option(label,value);method.append(option);}methodLabel.append(method);
  const refLabel=document.createElement("label");refLabel.textContent="External payment reference";
  const ref=document.createElement("input");ref.required=true;ref.minLength=3;ref.maxLength=120;refLabel.append(ref);
  const dateLabel=document.createElement("label");dateLabel.textContent="Actual paid date";
  const date=document.createElement("input");date.type="date";date.required=true;const now=new Date();date.value=[now.getFullYear(),String(now.getMonth()+1).padStart(2,"0"),String(now.getDate()).padStart(2,"0")].join("-");dateLabel.append(date);
  const noteLabel=document.createElement("label");noteLabel.textContent="Internal note (optional)";
  const note=document.createElement("textarea");note.rows=2;note.maxLength=2000;noteLabel.append(note);
  const submit=document.createElement("button");submit.type="submit";submit.className="admin-button admin-button--primary";submit.textContent="Record completed payment";
  const hint=document.createElement("p");hint.textContent="Only record a payment after Rewario has independently confirmed it was paid. This does not send money.";
  form.append(amountLabel,methodLabel,refLabel,dateLabel,noteLabel,hint,submit);
  form.addEventListener("submit",event=>{event.preventDefault();const raw=amount.value.trim();const parts=raw.split(".");if(parts.length>2||(parts[1]||"").length>exponent){financeMessage("Enter a valid amount using up to "+exponent+" decimal places.","error");return;}const minor=(BigInt(parts[0]||"0")*10n**BigInt(exponent)+BigInt(((parts[1]||"")+"0".repeat(exponent)).slice(0,exponent)||"0")).toString();if(BigInt(minor)<=0n||BigInt(minor)>BigInt(invoice.outstanding_minor)){financeMessage("Payment amount must not exceed the outstanding invoice balance.","error");return;}const paidAt=new Date(date.value+"T12:00:00").toISOString();financeSubmit({action:"record_payment",supplier_id:invoice.supplier_id,invoice_id:invoice.id,amount_minor:minor,currency_code:invoice.currency_code,method:method.value,external_reference:ref.value.trim(),paid_at:paidAt,note:note.value.trim()},submit);});
  card.append(form);
 }
 return card;
}
const supplierFinanceReport=document.querySelector("#supplier-finance-report");
function financeRenderReport(report,currencies){
 supplierFinanceReport.replaceChildren();
 const heading=document.createElement("p");
 heading.textContent="As of "+(report?.as_of_date||"date unavailable")+" · Generated "+(report?.generated_at?new Date(report.generated_at).toLocaleString():"time unavailable");
 supplierFinanceReport.append(heading);
 const summaries=report?.currency_summaries||[];
 if(!summaries.length){const empty=document.createElement("p");empty.textContent="No supplier invoice or payment ledger entries exist yet. Reporting will populate from genuine records.";supplierFinanceReport.append(empty);}
 const grid=document.createElement("div");grid.className="supplier-finance-report-grid";
 for(const row of summaries){
  const card=document.createElement("article");card.className="supplier-finance-report-card";
  const title=document.createElement("h4");title.textContent=row.currency_code+" · "+row.invoice_count+" invoices · "+row.payment_count+" payments";card.append(title);
  const dl=document.createElement("dl");
  const fields=[
   ["Invoiced (excluding rejected)",row.invoiced_minor],
   ["Approved payable",row.approved_payable_minor],
   ["Allocated to invoices",row.allocated_to_invoices_minor],
   ["Outstanding payable",row.outstanding_minor],
   ["Overdue payable",row.overdue_minor],
   ["Recorded payments",row.recorded_payment_minor],
   ["Payment allocations",row.payment_allocated_minor],
   ["Unallocated payments",row.unallocated_payment_minor]
  ];
  for(const [label,value] of fields){const dt=document.createElement("dt");dt.textContent=label;const dd=document.createElement("dd");dd.textContent=financeMoney(value||"0",row.currency_code,currencies);dl.append(dt,dd);}
  const counts=document.createElement("p");counts.textContent="Submitted "+row.submitted_count+" · Under review "+row.under_review_count+" · Approved/part-paid "+row.approved_count+" · Paid "+row.paid_invoice_count+" · Overdue invoices "+row.overdue_invoice_count;
  card.append(dl,counts);grid.append(card);
 }
 supplierFinanceReport.append(grid);
 const exceptions=report?.exceptions||[];
 const panel=document.createElement("section");panel.className="supplier-finance-exceptions";panel.dataset.kind=exceptions.length?"warning":"ok";
 const title=document.createElement("h4");title.textContent="Ledger reconciliation exceptions: "+(report?.exception_count??exceptions.length);panel.append(title);
 if(!exceptions.length){const clean=document.createElement("p");clean.textContent="No allocation, currency, supplier, invoice-balance or payment-status mismatches were detected in the current ledger.";panel.append(clean);}
 else{
  const list=document.createElement("ul");
  for(const issue of exceptions){const item=document.createElement("li");item.textContent=issue.issue_type.replaceAll("_"," ")+" · "+issue.record_reference+" · "+issue.currency_code+" · "+JSON.stringify(issue.details);list.append(item);}
  panel.append(list);
 }
 if(report?.is_exception_list_truncated){const note=document.createElement("p");note.textContent="The exception list is capped at 500 records. The total count shown is the returned list size; further exceptions may exist. Investigate before closing reconciliation.";panel.append(note);}
 supplierFinanceReport.append(panel);
}
async function loadSupplierFinance(){
 if(supplierFinanceBusy)return;supplierFinanceBusy=true;financeMessage("Loading private supplier finance records…");
 try{
  const data=await financeRequest(null);supplierFinancePanel.hidden=false;supplierFinanceInvoices.replaceChildren();supplierFinancePayments.replaceChildren();
  financeRenderReport(data.reconciliation_report,data.currencies);
  for(const invoice of data.invoices||[])supplierFinanceInvoices.append(financeRenderInvoice(invoice,data));
  if(!supplierFinanceInvoices.children.length)supplierFinanceInvoices.textContent="No supplier invoices have been submitted. This is expected until genuine supplier partners are onboarded and fulfilment orders exist.";
  const paymentMap=new Map((data.payments||[]).map(x=>[x.id,x]));
  for(const payment of data.payments||[]){const supplier=payment.supplier||{};const card=financeCard(payment.payment_reference,(supplier.trading_name||supplier.legal_business_name||supplier.supplier_reference||"Supplier")+" · "+financeMoney(payment.amount_minor,payment.currency_code,data.currencies)+" · "+payment.payment_method+" · "+payment.paid_at);const ref=document.createElement("p");ref.textContent="External reference: "+payment.external_reference;card.append(ref);supplierFinancePayments.append(card);}
  if(!supplierFinancePayments.children.length)supplierFinancePayments.textContent="No supplier payments have been recorded.";
  financeMessage("Supplier finance queue loaded.");
 }catch(error){supplierFinancePanel.hidden=true;financeMessage(error instanceof Error?error.message:"Supplier finance queue could not be loaded.","error");}
 finally{supplierFinanceBusy=false;}
}
document.querySelector("#supplier-finance-refresh")?.addEventListener("click",loadSupplierFinance);
await loadSupplierFinance();
