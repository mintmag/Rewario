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
      const invoiceButton = document.createElement("button"); invoiceButton.type = "button"; invoiceButton.className = "admin-button admin-button--secondary"; invoiceButton.textContent = "Invoices"; invoiceButton.addEventListener("click", () => openSupplierInvoices(item.id, item.legal_business_name || item.supplier_reference)); caseCell.append(document.createTextNode(" "), invoiceButton);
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


const supplierInvoicePanel=document.querySelector("#supplier-invoice-panel");
const supplierInvoiceStatus=document.querySelector("#supplier-invoice-status");
const supplierInvoiceList=document.querySelector("#supplier-invoice-list");
const supplierInvoiceForm=document.querySelector("#supplier-invoice-upload");
let activeInvoiceSupplierId="",invoiceUploadKey="",invoiceUploadFingerprint="";
function announceSupplierInvoices(message,kind="info"){
 supplierInvoiceStatus.textContent=message;supplierInvoiceStatus.dataset.kind=kind;supplierInvoiceStatus.hidden=!message;
}
async function supplierInvoiceRequest(method="GET",body=null,headers={}){
 const url=new URL("/functions/v1/admin-supplier-invoice-documents",config.supabaseUrl);
 if(method==="GET"&&activeInvoiceSupplierId)url.searchParams.set("supplierId",activeInvoiceSupplierId);
 const response=await fetch(url.href,{
  method,headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json",...(body?{"Content-Type":"application/json"}:{}),...headers},
  ...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"
 });
 let payload;try{payload=await response.json();}catch{throw new Error("The supplier invoice service returned an unreadable response.");}
 if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier invoice request failed.");
 return payload.data;
}
async function openSupplierInvoices(supplierId,label){
 activeInvoiceSupplierId=supplierId;
 document.querySelector("#supplier-invoice-summary").textContent=label+" · "+supplierId;
 supplierInvoicePanel.hidden=false;supplierInvoicePanel.scrollIntoView({behavior:"smooth",block:"start"});
 await loadSupplierInvoices();
}
function invoiceMoney(minor,currency){
 try{return new Intl.NumberFormat("en-NG",{style:"currency",currency,maximumFractionDigits:2}).format(Number(BigInt(String(minor)))/100);}
 catch{return currency+" "+String(minor);}
}
async function loadSupplierInvoices(){
 if(!activeInvoiceSupplierId)return;
 announceSupplierInvoices("Loading private supplier invoices…");
 try{
  const data=await supplierInvoiceRequest("GET");
  supplierInvoiceForm.hidden=!data.capabilities?.upload;
  supplierInvoiceList.replaceChildren();
  if(!data.invoices?.length){const p=document.createElement("p");p.className="admin-footnote";p.textContent="No supplier invoices have been registered for this supplier.";supplierInvoiceList.append(p);}
  for(const invoice of data.invoices||[]){
   const card=document.createElement("article");card.className="supplier-evidence-item";
   const heading=document.createElement("div");heading.className="supplier-evidence-item__heading";
   const title=document.createElement("strong");title.textContent=invoice.invoiceNumber+" · "+invoiceMoney(invoice.amountMinor,invoice.currency);
   const state=document.createElement("span");state.className="supplier-state";state.dataset.state=invoice.status;state.textContent=invoice.status.replaceAll("_"," ");
   heading.append(title,state);card.append(heading);
   const meta=document.createElement("p");const po=invoice.purchaseOrder;meta.textContent="Invoice date "+invoice.invoiceDate+" · Purchase order "+(po?.reference||invoice.procurementOrderId)+" · PO total "+(po?invoiceMoney(po.totalCostMinor,po.currency):"unavailable")+" · "+invoice.fileName+" · "+Math.ceil(invoice.fileSizeBytes/1024)+" KB";
   card.append(meta);
   if(invoice.downloadUrl){const link=document.createElement("a");link.href=invoice.downloadUrl;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Open private PDF (60-second link)";card.append(link);}
   else{const unavailable=document.createElement("p");unavailable.textContent="Secure PDF link temporarily unavailable.";card.append(unavailable);}
   if(invoice.verificationNote){const note=document.createElement("p");note.textContent="Verification note: "+invoice.verificationNote;card.append(note);}
   if(invoice.approvalNote){const note=document.createElement("p");note.textContent="Approval note: "+invoice.approvalNote;card.append(note);}
   const actions=document.createElement("div");actions.className="supplier-form-actions";
   if(data.capabilities?.review&&invoice.status==="submitted"&&invoice.downloadUrl){
    const note=document.createElement("input");note.type="text";note.maxLength=1000;note.placeholder="Private verification note (optional)";
    const verify=document.createElement("button");verify.type="button";verify.className="admin-button admin-button--primary";verify.textContent="Verify document";
    const reject=document.createElement("button");reject.type="button";reject.className="admin-button admin-button--secondary";reject.textContent="Reject document";
    const decide=async(decision)=>{verify.disabled=true;reject.disabled=true;try{await supplierInvoiceRequest("POST",{invoiceId:invoice.id,decision,note:note.value.trim()},{"X-Rewario-Action":"review"});announceSupplierInvoices("Invoice "+decision+" recorded. Refreshing the register.");await loadSupplierInvoices();}catch(e){announceSupplierInvoices(e.message||"Invoice review failed.","error");verify.disabled=false;reject.disabled=false;}};
    verify.addEventListener("click",()=>decide("verified"));reject.addEventListener("click",()=>decide("rejected"));
    actions.append(note,verify,reject);
   }
   if(data.capabilities?.approve&&invoice.status==="verified"&&invoice.downloadUrl){
    const note=document.createElement("input");note.type="text";note.maxLength=1000;note.placeholder="Private approval note (optional)";
    const approve=document.createElement("button");approve.type="button";approve.className="admin-button admin-button--primary";approve.textContent="Approve for accounts payable";
    approve.addEventListener("click",async()=>{approve.disabled=true;try{await supplierInvoiceRequest("POST",{invoiceId:invoice.id,note:note.value.trim()},{"X-Rewario-Action":"approve"});announceSupplierInvoices("Verified invoice approved for accounts payable.");await loadSupplierInvoices();}catch(e){announceSupplierInvoices(e.message||"Invoice approval failed.","error");approve.disabled=false;}});
    actions.append(note,approve);
   }
   if(actions.children.length)card.append(actions);
   if(invoice.verifiedAt){const audit=document.createElement("p");audit.className="admin-footnote";audit.textContent="Verified "+new Date(invoice.verifiedAt).toLocaleString()+" · Reviewer "+invoice.verifiedBy;card.append(audit);}
   if(invoice.approvedAt){const audit=document.createElement("p");audit.className="admin-footnote";audit.textContent="Approved "+new Date(invoice.approvedAt).toLocaleString()+" · Approver "+invoice.approvedBy;card.append(audit);}
   supplierInvoiceList.append(card);
  }
  announceSupplierInvoices("Private invoice register loaded. Only verified invoices can proceed to separate approval.");
 }catch(e){supplierInvoiceForm.hidden=true;announceSupplierInvoices(e instanceof Error?e.message:"Supplier invoices could not be loaded.","error");}
}
supplierInvoiceForm.addEventListener("submit",async event=>{
 event.preventDefault();
 const file=document.querySelector("#supplier-invoice-file").files?.[0];
 const orderId=document.querySelector("#supplier-invoice-order-id").value.trim();
 const invoiceNumber=document.querySelector("#supplier-invoice-number").value.trim();
 const invoiceDate=document.querySelector("#supplier-invoice-date").value;
 const currency=document.querySelector("#supplier-invoice-currency").value.trim().toUpperCase();
 const amount=document.querySelector("#supplier-invoice-amount").value;
 const submit=document.querySelector("#supplier-invoice-submit");
 if(!file||file.size<1||file.size>10*1024*1024||!(file.type==="application/pdf"||(!file.type&&file.name.toLowerCase().endsWith(".pdf")))){
  announceSupplierInvoices("Choose a valid PDF no larger than 10 MB.","error");return;
 }
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)){
  announceSupplierInvoices("Enter the complete Rewario purchase-order ID.","error");return;
 }
 let minor;
 try{const match=/^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(amount.trim());if(!match)throw new Error();minor=(BigInt(match[1])*100n+BigInt((match[2]||"").padEnd(2,"0")||"0")).toString();if(minor==="0"||minor.length>15)throw new Error();}catch{announceSupplierInvoices("Enter a positive invoice amount with no more than two decimal places.","error");return;}
 const fingerprint=JSON.stringify({supplierId:activeInvoiceSupplierId,orderId,invoiceNumber,invoiceDate,currency,minor,fileName:file.name,size:file.size,lastModified:file.lastModified});
 if(fingerprint!==invoiceUploadFingerprint){invoiceUploadFingerprint=fingerprint;invoiceUploadKey=crypto.randomUUID();}
 submit.disabled=true;announceSupplierInvoices("Checking PDF and securely uploading invoice…");
 try{
  const response=await fetch(new URL("/functions/v1/admin-supplier-invoice-documents",config.supabaseUrl),{
   method:"POST",headers:{
    Authorization:"Bearer "+await getToken(),Accept:"application/json","Content-Type":"application/pdf",
    "X-Rewario-Action":"upload","X-Supplier-Id":activeInvoiceSupplierId,"X-Procurement-Order-Id":orderId,
    "X-Invoice-Number":invoiceNumber,"X-Invoice-Date":invoiceDate,"X-Invoice-Currency":currency,
    "X-Invoice-Amount-Minor":minor,"X-File-Name":encodeURIComponent(file.name),"Idempotency-Key":invoiceUploadKey
   },body:file,cache:"no-store",credentials:"omit",redirect:"error"
  });
  let payload;try{payload=await response.json();}catch{throw new Error("The invoice upload service returned an unreadable response.");}
  if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier invoice upload failed.");
  invoiceUploadKey="";invoiceUploadFingerprint="";supplierInvoiceForm.reset();
  announceSupplierInvoices("Invoice PDF stored privately and registered for independent verification.");await loadSupplierInvoices();
 }catch(e){if(e instanceof Error&&e.message.toLowerCase().includes("upload session has expired")){invoiceUploadKey="";invoiceUploadFingerprint="";}announceSupplierInvoices(e instanceof Error?e.message:"Invoice upload failed. Retry with the same file and details.","error");}
 finally{submit.disabled=false;}
});
document.querySelector("#supplier-invoice-refresh")?.addEventListener("click",loadSupplierInvoices);
document.querySelector("#supplier-invoice-close").addEventListener("click",()=>{
 supplierInvoicePanel.hidden=true;activeInvoiceSupplierId="";supplierInvoiceList.replaceChildren();supplierInvoiceForm.reset();
});
