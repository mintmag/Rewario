import { getVerifiedUser, signOut } from "/js/auth.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";
import { listMyCorporateAccounts, getCorporateWorkspace, createCorporateCampaign } from "/js/services/corporate.service.js";
import { getPublicErrorMessage } from "/js/error-handler.js";
const status=document.querySelector("#corporate-status"),noAccount=document.querySelector("#corporate-no-account"),workspace=document.querySelector("#corporate-workspace"),accountSelect=document.querySelector("#corporate-account-select"),accountSummary=document.querySelector("#corporate-account-summary"),brandsRoot=document.querySelector("#corporate-brands"),campaignsRoot=document.querySelector("#corporate-campaigns"),brandSelect=document.querySelector("#campaign-brand"),brandPreview=document.querySelector("#corporate-brand-preview"),form=document.querySelector("#corporate-campaign-form"),submit=document.querySelector("#corporate-campaign-submit"),refresh=document.querySelector("#corporate-refresh"),logout=document.querySelector("#corporate-sign-out");
let accounts=[],brands=[],current=null,stopWatching,pendingCampaignIdempotencyKey=null;
function node(tag,cls,value){const e=document.createElement(tag);if(cls)e.className=cls;if(value!==undefined&&value!==null)e.textContent=String(value);return e;}
function announce(message,kind="info"){status.textContent=message;status.dataset.kind=kind;status.hidden=!message;}
function label(value){return String(value||"").replaceAll("_"," ").replace(/\b\w/g,x=>x.toUpperCase());}
function date(value){if(!value)return "Not scheduled";const d=new Date(value);return Number.isFinite(d.getTime())?new Intl.DateTimeFormat("en-NG",{dateStyle:"medium",timeStyle:"short"}).format(d):"Date to be confirmed";}
function renderAccount(account,membership){accountSummary.replaceChildren();const name=node("h2","",account.trading_name||account.legal_business_name||"Business account");const detail=node("p","", "Account reference: "+account.account_reference+" · Role: "+label(membership.member_role||"owner"));const state=node("span","corporate-status-pill",label(account.account_status)+" · "+label(account.verification_status));state.dataset.state=account.verification_status;accountSummary.append(name,detail,state);const enabled=account.account_status==="active"&&account.verification_status==="verified"&&["owner","business_admin","campaign_manager"].includes(membership.member_role||"owner");form.querySelectorAll("input,select,button").forEach(control=>{if(control.id!=="corporate-refresh")control.disabled=!enabled;});if(!enabled)announce("Your business account must be active and verified, and your role must allow campaign management, before campaign drafts can be created.","info");}
function renderSelectedBrandPreview(){
  const selected=brands.find(item=>item.id===brandSelect.value);
  brandPreview.replaceChildren();
  if(!selected){brandPreview.hidden=true;return;}
  brandPreview.hidden=false;
  if(selected.logo_url){const image=node("img","corporate-brand-preview__logo");image.src=selected.logo_url;image.alt=selected.brand_name+" logo";image.loading="lazy";brandPreview.append(image);}
  const details=node("div","corporate-brand-preview__details");
  details.append(node("strong","",selected.brand_name));
  if(selected.approved_sender_name)details.append(node("span","", "Approved sender name: "+selected.approved_sender_name));
  if(selected.approved_signature)details.append(node("small","",selected.approved_signature));
  details.append(node("span","corporate-status-pill",selected.approved_at?"Approved brand":"Awaiting approval"));
  brandPreview.append(details);
}
function renderBrands(items){
  brands=items||[];
  brandsRoot.replaceChildren();
  brandSelect.replaceChildren(new Option("Use the account's default presentation",""));
  if(!brands.length){brandsRoot.append(node("p","corporate-empty","No active brand profiles are available yet."));renderSelectedBrandPreview();return;}
  for(const b of brands){
    const card=node("article","corporate-list-item corporate-brand-item");
    if(b.logo_url){const image=node("img","corporate-brand-list-logo");image.src=b.logo_url;image.alt=b.brand_name+" logo";image.loading="lazy";card.append(image);}
    const info=node("div","corporate-brand-list-info");
    info.append(node("strong","",b.brand_name),node("span","",b.approved_at?"Approved brand profile":"Awaiting approval"));
    if(b.approved_sender_name)info.append(node("small","", "Sender: "+b.approved_sender_name));
    card.append(info);brandsRoot.append(card);
    if(b.approved_at&&b.is_active)brandSelect.append(new Option(b.brand_name,b.id));
  }
  const defaultBrand=brands.find(item=>item.is_default&&item.is_active&&item.approved_at);
  if(defaultBrand)brandSelect.value=defaultBrand.id;
  renderSelectedBrandPreview();
}
function renderCampaigns(campaigns){campaignsRoot.replaceChildren();if(!campaigns.length){campaignsRoot.append(node("p","corporate-empty","Your campaign drafts will appear here."));return;}for(const c of campaigns){const card=node("article","corporate-list-item");const top=node("div","corporate-campaign-top");top.append(node("strong","",c.campaign_name),node("span","corporate-status-pill",label(c.campaign_status)));card.append(top,node("p","",c.campaign_reference+" · "+label(c.campaign_type)+" · "+label(c.gifting_service)));if(c.campaign_description)card.append(node("p","corporate-campaign-description",c.campaign_description));card.append(node("small","", "Planned recipients: "+c.planned_recipient_count+" · "+date(c.starts_at)));campaignsRoot.append(card);}}
async function loadWorkspace(accountId){refresh.disabled=true;try{const data=await getCorporateWorkspace(accountId);current=data;renderAccount(data.account,data.membership||{member_role:"owner"});renderBrands(data.brands);renderCampaigns(data.campaigns);announce("Business workspace loaded.");}catch(error){announce(getPublicErrorMessage(error,"Your business workspace could not be loaded."),"error");}finally{refresh.disabled=false;}}
async function initialise(){try{const user=await getVerifiedUser();if(!user){globalThis.location.replace("/auth/login.html");return;}stopWatching=watchForSignOut(getSupabaseClient(),()=>{stopWatching?.();globalThis.location.replace("/auth/login.html");});accounts=await listMyCorporateAccounts();if(!accounts.length){noAccount.hidden=false;workspace.hidden=true;return;}noAccount.hidden=true;workspace.hidden=false;accountSelect.replaceChildren();for(const account of accounts)accountSelect.append(new Option(account.trading_name||account.legal_business_name||account.account_reference,account.id));await loadWorkspace(accounts[0].id);}catch(error){announce(getPublicErrorMessage(error,"Your business workspace could not be loaded. Please try again."),"error");}}
accountSelect.addEventListener("change",()=>void loadWorkspace(accountSelect.value));
brandSelect.addEventListener("change",renderSelectedBrandPreview);
refresh.addEventListener("click",()=>void loadWorkspace(accountSelect.value));
form.addEventListener("input",()=>{if(!submit.disabled)pendingCampaignIdempotencyKey=null;});
form.addEventListener("submit",async event=>{event.preventDefault();if(submit.disabled||!current)return;const data=new FormData(form);const count=Number(data.get("plannedRecipientCount"));const starts=String(data.get("startsAt")||"");const ends=String(data.get("endsAt")||"");if(starts&&ends&&new Date(ends)<=new Date(starts)){announce("The campaign end date must be after its start date.","error");return;}submit.disabled=true;pendingCampaignIdempotencyKey ||= "corporate-campaign-"+crypto.randomUUID();announce("Saving your campaign draft…");try{await createCorporateCampaign(accountSelect.value,{idempotencyKey:pendingCampaignIdempotencyKey,campaignName:String(data.get("campaignName")).trim(),campaignType:String(data.get("campaignType")),giftingService:String(data.get("giftingService")),brandProfileId:String(data.get("brandProfileId")||"")||null,campaignDescription:String(data.get("campaignDescription")||"").trim(),startsAt:starts?new Date(starts).toISOString():null,endsAt:ends?new Date(ends).toISOString():null,plannedRecipientCount:count});form.reset();pendingCampaignIdempotencyKey=null;await loadWorkspace(accountSelect.value);announce("Your campaign draft has been saved. It has not been approved, funded or sent.","success");}catch(error){announce(getPublicErrorMessage(error,"Your campaign draft could not be saved. Please try again."),"error");}finally{submit.disabled=false;}});
logout.addEventListener("click",async()=>{logout.disabled=true;try{const {error}=await signOut();if(error)throw error;globalThis.location.replace("/auth/login.html");}catch{announce("You could not be signed out. Please try again.","error");logout.disabled=false;}});
await initialise();
