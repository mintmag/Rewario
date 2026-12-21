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
  if (!data?.success || !Array.isArray(data?.data?.rules) || !Array.isArray(data?.data?.categories)) throw new Error("The pricing service returned an invalid response.");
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
async function load() {
  refresh.disabled = true;
  announce("Loading pricing configuration…");
  try {
    const data = await request();
    renderSummary(data.summary);
    renderCategories(data.categories);
    renderRules(data.rules);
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
logout.addEventListener("click",async()=>{
  logout.disabled=true;
  try { const {error}=await signOut(); if(error) throw error; globalThis.location.replace("/auth/login.html"); }
  catch { announce("You could not be signed out. Please try again.","error"); logout.disabled=false; }
});
