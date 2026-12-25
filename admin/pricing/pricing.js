import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";
import { getVerifiedUser, signOut } from "/js/auth.js";
import { watchForSignOut } from "/js/session-guard.js";
import { getPublicErrorMessage } from "/js/error-handler.js";

const status = document.querySelector("#pricing-status");
const identity = document.querySelector("#pricing-identity");
const rulesRoot = document.querySelector("#pricing-rules");
const categoriesRoot = document.querySelector("#pricing-categories");
const summaryRoot = document.querySelector("#pricing-summary");
const proposalForm = document.querySelector("#pricing-proposal-form");
const proposalCategory = document.querySelector("#proposal-category");
const proposalComponents = document.querySelector("#proposal-components");
const changeQueue = document.querySelector("#pricing-change-queue");
const revisionQueue = document.querySelector("#pricing-revision-queue");
let editingRuleId = null;
let editingRuleActive = true;
let editingRuleMeta = null;
const refresh = document.querySelector("#pricing-refresh");
const logout = document.querySelector("#pricing-sign-out");
let config;
let stopWatching;

function announce(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}
function node(tag, className, value) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (value !== undefined && value !== null) item.textContent = String(value);
  return item;
}
function money(value, currency = "NGN") {
  try { return new Intl.NumberFormat("en-NG", { style: "currency", currency }).format(Number(value) / 100); }
  catch { return currency + " " + String(value); }
}
function date(value) {
  if (!value) return "No expiry";
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium" }).format(d) : "Date unavailable";
}
async function request() {
  const { data, error } = await getSupabaseClient().functions.invoke("admin-pricing", { method: "GET" });
  if (error) {
    const response = error.context instanceof Response ? await error.context.clone().json().catch(() => null) : null;
    throw new Error(response?.message || "Pricing configuration could not be loaded.");
  }
  if (!data?.success || !Array.isArray(data?.data?.rules) || !Array.isArray(data?.data?.categories) || !Array.isArray(data?.data?.availableComponents)) throw new Error("The pricing service returned an invalid response.");
  return data.data;
}
function renderSummary(summary) {
  summaryRoot.replaceChildren();
  for (const [label, value] of [["All rules",summary.totalRules],["Active rules",summary.activeRules],["Inactive rules",summary.inactiveRules],["Active categories",summary.activeCategories]]) {
    const card = node("div","pricing-summary-card");
    card.append(node("span","",label),node("strong","",value));
    summaryRoot.append(card);
  }
  summaryRoot.hidden = false;
}
function renderCategories(categories) {
  categoriesRoot.replaceChildren();
  if (!categories.length) {
    categoriesRoot.append(node("p","admin-empty","No pricing categories have been configured."));
    return;
  }
  for (const category of categories) {
    const item = node("article","pricing-category");
    item.append(node("strong","",category.category_name));
    item.append(node("span","",category.service_type.replaceAll("_"," ")));
    item.append(node("small","",category.is_active ? "Active" : "Inactive"));
    categoriesRoot.append(item);
  }
}
function renderRules(rules) {
  rulesRoot.replaceChildren();
  if (!rules.length) {
    rulesRoot.append(node("p","admin-empty","No pricing rules have been configured yet. Customer quotations remain unavailable until Rewario approves and activates the required prices."));
    return;
  }
  for (const rule of rules) {
    const card = node("article","pricing-rule");
    const top = node("div","pricing-rule-top");
    const heading = node("div");
    heading.append(node("h3","",rule.rule_name),node("p","pricing-rule-code",rule.rule_code));
    const badge = node("span","admin-status",rule.is_active ? "Active" : "Inactive");
    badge.classList.toggle("is-success",rule.is_active);
    badge.classList.toggle("is-warning",!rule.is_active);
    top.append(heading,badge);
    card.append(top);
    card.append(node("p","pricing-rule-description",rule.description || rule.category?.category_name || rule.category?.service_type || "Pricing rule"));
    card.append(node("small","pricing-rule-code","Version " + (rule.currentVersion || "Not yet recorded")));
    const edit = node("button","admin-button admin-button--secondary","Propose a change");
    edit.type = "button";
    edit.addEventListener("click", () => beginRuleRevision(rule));
    card.append(edit);
    const meta = node("div","pricing-rule-meta");
    for (const [label,value] of [["Service",rule.category?.service_type?.replaceAll("_"," ") || "—"],["Currency",rule.currency_code],["Method",rule.pricing_method.replaceAll("_"," ")],["Base amount",money(rule.base_amount_minor,rule.currency_code)],["Priority",rule.priority],["Valid until",date(rule.valid_until)]]) {
      const cell=node("div");
      cell.append(node("span","",label),node("strong","",value));
      meta.append(cell);
    }
    card.append(meta);
    const components = node("div","pricing-component-list");
    components.append(node("h4","","Price components"));
    if (!rule.components.length) components.append(node("p","admin-empty","No components are attached to this rule."));
    else for (const component of rule.components) {
      const row=node("div","pricing-component");
      row.append(node("span","",component.name + (component.mandatory ? " · Required" : "")));
      row.append(node("strong","",money(component.amountMinor,rule.currency_code)));
      row.append(node("small","",component.active ? "Active" : "Inactive"));
      components.append(row);
    }
    card.append(components);
    rulesRoot.append(card);
  }
}

async function loadChangeRequests() {
  const { data, error } = await getSupabaseClient().functions.invoke("admin-pricing-changes", { method: "GET" });
  if (error || !data?.success || !Array.isArray(data?.data?.requests)) throw new Error("Pricing proposals could not be loaded.");
  return data.data.requests;
}
function renderProposalBuilder(data) {
  proposalCategory.replaceChildren(new Option("Choose a category", ""));
  for (const category of data.categories.filter((item) => item.is_active)) {
    const option = new Option(category.category_name + " · " + category.service_type.replaceAll("_"," "), category.id);
    option.dataset.serviceType = category.service_type;
    proposalCategory.add(option);
  }
  const baseInput = document.querySelector("#proposal-base");
  const updateBasePolicy = () => {
    const selectedCategory = proposalCategory.selectedOptions[0];
    const componentOnly = selectedCategory?.dataset.serviceType === "physical_surprises";
    baseInput.disabled = componentOnly;
    if (componentOnly) baseInput.value = "0";
  };
  proposalCategory.onchange = updateBasePolicy;
  updateBasePolicy();
  proposalComponents.replaceChildren();
  if (!data.availableComponents.length) {
    proposalComponents.append(node("p","admin-empty","No active fixed or per-unit components are available."));
    return;
  }
  for (const component of data.availableComponents) {
    const label = node("label","pricing-component-choice");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.componentId = component.id;
    checkbox.required = false;
    const name = node("span","",component.component_name + " · " + component.component_type.replaceAll("_"," "));
    const amount = document.createElement("input");
    amount.type = "number";
    amount.min = "0";
    amount.step = "0.01";
    amount.value = "0";
    amount.setAttribute("aria-label",component.component_name + " amount");
    amount.dataset.amountFor = component.id;
    amount.disabled = true;
    checkbox.addEventListener("change",() => { amount.disabled = !checkbox.checked; });
    label.append(checkbox,name,amount);
    proposalComponents.append(label);
  }
}
function renderChangeQueue(requests) {
  changeQueue.replaceChildren();
  const pending = requests.filter((item) => item.status === "pending_approval");
  if (!pending.length) {
    changeQueue.append(node("p","admin-empty","There are no pricing proposals awaiting review."));
    return;
  }
  for (const item of pending) {
    const card = node("article","pricing-change-card");
    const rule = item.proposal?.rule || {};
    card.append(node("h3","",rule.rule_name || item.reference));
    card.append(node("p","pricing-rule-code",item.reference + " · " + (rule.rule_code || "Rule proposal")));
    card.append(node("p","",[
      rule.currency_code || "NGN",
      rule.pricing_method || "—",
      "Base: " + money(rule.base_amount_minor || 0,rule.currency_code || "NGN"),
      "Components: " + (item.proposal?.components?.length || 0),
    ].join(" · ")));
    card.append(node("small","",item.submittedByCurrentUser ? "Submitted by you · independent review required" : "Submitted by another administrator"));
    if (item.canReview) {
      const note = document.createElement("textarea");
      note.rows = 2;
      note.maxLength = 1000;
      note.placeholder = "Optional approval note; required when rejecting.";
      note.setAttribute("aria-label","Review note");
      const actions = node("div","pricing-review-actions");
      const approve = node("button","admin-button admin-button--primary","Approve and activate");
      approve.type = "button";
      const reject = node("button","admin-button admin-button--secondary","Reject proposal");
      reject.type = "button";
      approve.addEventListener("click",() => void decidePricing(item.id,"approve",note.value,approve,reject));
      reject.addEventListener("click",() => void decidePricing(item.id,"reject",note.value,approve,reject));
      actions.append(approve,reject);
      card.append(note,actions);
    } else {
      card.append(node("p","pricing-note","You cannot review a proposal you submitted."));
    }
    changeQueue.append(card);
  }
}
async function decidePricing(id,decision,note,approve,reject) {
  if (decision === "reject" && note.trim().length < 5) {
    announce("Please provide a rejection reason of at least five characters.","error");
    return;
  }
  approve.disabled = true;
  reject.disabled = true;
  try {
    const {data,error} = await getSupabaseClient().functions.invoke("admin-pricing-decisions",{
      method:"POST",body:{request_id:id,decision,decision_note:note.trim() || null},
    });
    if (error || !data?.success) throw new Error(data?.message || "The pricing decision could not be saved.");
    announce(data.message || "Pricing decision saved.");
    await load();
  } catch(error) {
    announce(getPublicErrorMessage(error,"The pricing decision could not be saved."),"error");
    approve.disabled = false;
    reject.disabled = false;
  }
}
async function loadRevisionRequests() {
  const {data,error}=await getSupabaseClient().functions.invoke("admin-pricing-revisions",{method:"GET"});
  if(error||!data?.success||!Array.isArray(data?.data?.requests)) throw new Error("Pricing revisions could not be loaded.");
  return data.data.requests;
}
function renderRevisionQueue(requests) {
  revisionQueue.replaceChildren();
  const pending=requests.filter(item=>item.request_status==="pending_approval");
  if(!pending.length){revisionQueue.append(node("p","admin-empty","There are no proposed changes awaiting review."));return;}
  for(const item of pending){
    const card=node("article","pricing-change-card");
    const rule=item.proposed_rule?.rule||{};
    card.append(node("h3","",rule.rule_name||item.request_reference));
    card.append(node("p","pricing-rule-code",item.request_reference+" · "+item.pricing_rule_id));
    card.append(node("p","", "Proposed base: "+money(rule.base_amount_minor||0,rule.currency_code||"NGN")+" · Components: "+(item.proposed_rule?.components?.length||0)));
    card.append(node("small","",item.submittedByCurrentUser?"Submitted by you · independent review required":"Submitted by another administrator"));
    if(item.canReview){
      const note=document.createElement("textarea");note.rows=2;note.maxLength=1000;note.placeholder="Optional approval note; required when rejecting.";
      const actions=node("div","pricing-review-actions");
      const approve=node("button","admin-button admin-button--primary","Approve revision");
      const reject=node("button","admin-button admin-button--secondary","Reject revision");
      approve.type=reject.type="button";
      approve.addEventListener("click",()=>void decideRevision(item.id,"approve",note.value,approve,reject));
      reject.addEventListener("click",()=>void decideRevision(item.id,"reject",note.value,approve,reject));
      actions.append(approve,reject);card.append(note,actions);
    }else card.append(node("p","pricing-note","You cannot review a revision you submitted."));
    revisionQueue.append(card);
  }
}
async function decideRevision(id,decision,note,approve,reject){
  if(decision==="reject"&&note.trim().length<5){announce("Please provide a rejection reason of at least five characters.","error");return;}
  approve.disabled=reject.disabled=true;
  try{
    const {data,error}=await getSupabaseClient().functions.invoke("admin-pricing-revision-decisions",{method:"POST",body:{request_id:id,decision,decision_note:note.trim()||null}});
    if(error||!data?.success)throw new Error(data?.message||"The pricing revision could not be reviewed.");
    announce(data.message||"Pricing revision reviewed.");await load();
  }catch(error){announce(getPublicErrorMessage(error,"The pricing revision could not be reviewed."),"error");approve.disabled=reject.disabled=false;}
}
function beginRuleRevision(rule){
  editingRuleId=rule.id;
  editingRuleActive=!!rule.is_active;
  editingRuleMeta={minimum_amount_minor:rule.minimum_amount_minor,maximum_amount_minor:rule.maximum_amount_minor,valid_from:rule.valid_from,valid_until:rule.valid_until};
  proposalForm.closest(".admin-panel")?.querySelector("h2")?.replaceChildren(document.createTextNode("Propose a change to an existing rule"));
  proposalForm.querySelector("h2")?.replaceChildren(document.createTextNode("Propose a change to an existing rule"));
  document.querySelector("#proposal-code").value=rule.rule_code;
  document.querySelector("#proposal-code").readOnly=true;
  document.querySelector("#proposal-name").value=rule.rule_name;
  document.querySelector("#proposal-description").value=rule.description||"";
  proposalCategory.value=rule.category_id;proposalCategory.dispatchEvent(new Event("change"));
  document.querySelector("#proposal-currency").value=rule.currency_code;
  document.querySelector("#proposal-method").value=rule.pricing_method;
  document.querySelector("#proposal-base").value=Number(rule.base_amount_minor)/100;
  document.querySelector("#proposal-priority").value=rule.priority;
  document.querySelector("#proposal-country").value=rule.country_code||"";
  document.querySelector("#proposal-state").value=rule.state_code||"";
  document.querySelector("#proposal-city").value=rule.city_code||"";
  proposalComponents.querySelectorAll('input[type="checkbox"]').forEach(box=>{
    const match=rule.components.find(component=>component.componentId===box.dataset.componentId);
    box.checked=!!match;box.dispatchEvent(new Event("change"));
    const amount=proposalComponents.querySelector('[data-amount-for="'+box.dataset.componentId+'"]');
    if(match&&amount)amount.value=Number(match.amountMinor)/100;
  });
  const submit=proposalForm.querySelector("#proposal-submit");submit.textContent="Submit revision for independent review";
  proposalForm.scrollIntoView({behavior:"smooth",block:"start"});
  announce("Edit the proposed details below. The live rule will remain unchanged until another administrator approves.");
}

async function submitPricingProposal(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector("#proposal-submit");
  submit.disabled = true;
  try {
    const selected = [...proposalComponents.querySelectorAll('input[type="checkbox"]:checked')];
    if (!selected.length) throw new Error("Select at least one active price component.");
    const majorToMinor = (value) => {
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0 || number > 99999999999) throw new Error("Enter valid non-negative prices.");
      return String(Math.round(number * 100));
    };
    const rule = {
      rule_code:document.querySelector("#proposal-code").value.trim().toUpperCase(),
      rule_name:document.querySelector("#proposal-name").value.trim(),
      description:document.querySelector("#proposal-description").value.trim() || null,
      category_id:proposalCategory.value,
      country_code:document.querySelector("#proposal-country").value.trim().toUpperCase() || null,
      state_code:document.querySelector("#proposal-state").value.trim().toUpperCase() || null,
      city_code:document.querySelector("#proposal-city").value.trim().toUpperCase() || null,
      currency_code:document.querySelector("#proposal-currency").value.trim().toUpperCase(),
      pricing_method:document.querySelector("#proposal-method").value,
      base_amount_minor:majorToMinor(document.querySelector("#proposal-base").value),
      priority:Number(document.querySelector("#proposal-priority").value),
      is_active:editingRuleId ? editingRuleActive : true,
      ...(editingRuleMeta || {}),
    };
    const components = selected.map((checkbox,index) => ({
      component_id:checkbox.dataset.componentId,
      calculation_order:index + 1,
      amount_minor:majorToMinor(proposalComponents.querySelector('[data-amount-for="' + checkbox.dataset.componentId + '"]').value),
      is_mandatory:true,
    }));
    const {data,error} = editingRuleId
      ? await getSupabaseClient().functions.invoke("admin-pricing-revisions",{method:"POST",body:{pricing_rule_id:editingRuleId,proposal:{rule,components}}})
      : await getSupabaseClient().functions.invoke("admin-pricing-changes",{method:"POST",body:{proposal:{rule,components}}});
    if (error || !data?.success) throw new Error(data?.message || "The pricing proposal could not be submitted.");
    form.reset();
    editingRuleId=null;
    editingRuleMeta=null;
    document.querySelector("#proposal-code").readOnly=false;
    form.querySelector("#proposal-submit").textContent="Submit for independent review";
    form.closest(".admin-panel")?.querySelector("h2")?.replaceChildren(document.createTextNode("Propose a new pricing rule"));
    announce(data.message || "Pricing proposal submitted for independent review.");
    await load();
  } catch(error) {
    announce(getPublicErrorMessage(error,"The pricing proposal could not be submitted."),"error");
  } finally { submit.disabled = false; }
}

async function load() {
  refresh.disabled = true;
  announce("Loading pricing configuration…");
  try {
    const data = await request();
    renderSummary(data.summary);
    renderCategories(data.categories);
    renderRules(data.rules);
    renderProposalBuilder(data);
    renderChangeQueue(await loadChangeRequests());
    renderRevisionQueue(await loadRevisionRequests());
    announce("Pricing configuration loaded.");
  } catch (error) {
    announce(getPublicErrorMessage(error,"Pricing configuration could not be loaded."),"error");
    rulesRoot.replaceChildren(node("p","admin-empty","Pricing information is unavailable. Check your access and try again."));
  } finally { refresh.disabled = false; }
}
try {
  config = getRuntimeConfig();
  const user = await getVerifiedUser();
  if (!user) globalThis.location.replace("/auth/login.html");
  else {
    identity.textContent = user.email || "Signed in administrator";
    stopWatching = watchForSignOut(getSupabaseClient(), () => {
      stopWatching?.();
      globalThis.location.replace("/auth/login.html");
    });
    await load();
  }
} catch (error) {
  announce(getPublicErrorMessage(error,"Please sign in with an authorised administrator account."),"error");
}
refresh.addEventListener("click",() => void load());
proposalForm?.addEventListener("submit",(event) => void submitPricingProposal(event));
logout.addEventListener("click",async()=>{
  logout.disabled=true;
  try { const {error}=await signOut(); if(error) throw error; globalThis.location.replace("/auth/login.html"); }
  catch { announce("You could not be signed out. Please try again.","error"); logout.disabled=false; }
});
