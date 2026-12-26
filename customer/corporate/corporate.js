import { getVerifiedUser, signOut } from "/js/auth.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";
import { listMyCorporateAccounts, getCorporateWorkspace, createCorporateCampaign } from "/js/services/corporate.service.js";
import { getPublicErrorMessage } from "/js/error-handler.js";
const status=document.querySelector("#corporate-status"),noAccount=document.querySelector("#corporate-no-account"),workspace=document.querySelector("#corporate-workspace"),accountSelect=document.querySelector("#corporate-account-select"),accountSummary=document.querySelector("#corporate-account-summary"),brandsRoot=document.querySelector("#corporate-brands"),campaignsRoot=document.querySelector("#corporate-campaigns"),budgetsRoot=document.querySelector("#corporate-budgets"),approvalsRoot=document.querySelector("#corporate-approvals"),listsRoot=document.querySelector("#corporate-recipient-lists"),batchesRoot=document.querySelector("#corporate-batches"),importsRoot=document.querySelector("#corporate-imports"),organisationRoot=document.querySelector("#corporate-organisation"),billingRoot=document.querySelector("#corporate-billing"),eventsRoot=document.querySelector("#corporate-events"),brandSelect=document.querySelector("#campaign-brand"),brandPreview=document.querySelector("#corporate-brand-preview"),brandCard=document.querySelector("#campaign-brand-card"),brandCardHelp=document.querySelector("#corporate-card-brand-help"),campaignService=document.querySelector("#campaign-service"),digitalDesignSelect=document.querySelector("#corporate-digital-card-design"),physicalDesignSelect=document.querySelector("#corporate-physical-card-design"),digitalDesignField=document.querySelector("#corporate-digital-design-field"),physicalDesignField=document.querySelector("#corporate-physical-design-field"),designStatus=document.querySelector("#corporate-design-status"),form=document.querySelector("#corporate-campaign-form"),submit=document.querySelector("#corporate-campaign-submit"),refresh=document.querySelector("#corporate-refresh"),logout=document.querySelector("#corporate-sign-out");
let accounts=[],brands=[],current=null,stopWatching,pendingCampaignIdempotencyKey=null;

async function loadCorporateCardDesigns(){
 if(!digitalDesignSelect||!physicalDesignSelect)return;
 try{
  const {data,error}=await getSupabaseClient().from("gift_card_designs")
   .select("id,design_name,design_code,display_order")
   .contains("supported_contexts",["corporate_gift"])
   .eq("is_active",true).eq("publication_status","published")
   .order("display_order",{ascending:true}).limit(500);
  if(error)throw error;
  const designs=data||[];
  for(const select of [digitalDesignSelect,physicalDesignSelect]){
   select.replaceChildren(new Option("Choose a card design",""));
   for(const design of designs)select.add(new Option(design.design_name,design.id));
  }
  if(designStatus)designStatus.textContent=designs.length+" corporate-ready inner-card designs are available. Rewario identity remains compulsory.";
  updateCorporateDesignFields();
 }catch(error){if(designStatus)designStatus.textContent="The corporate card design collection could not be loaded. Refresh the page before creating a campaign.";}
}
function updateCorporateDesignFields(){
 const service=campaignService?.value||"mixed";
 if(digitalDesignField)digitalDesignField.hidden=service==="physical_surprises";
 if(physicalDesignField)physicalDesignField.hidden=service==="digital_gifts";
}
function node(tag,cls,value){const e=document.createElement(tag);if(cls)e.className=cls;if(value!==undefined&&value!==null)e.textContent=String(value);return e;}
function announce(message,kind="info"){status.textContent=message;status.dataset.kind=kind;status.hidden=!message;}
function label(value){return String(value||"").replaceAll("_"," ").replace(/\b\w/g,x=>x.toUpperCase());}
function date(value){if(!value)return "Not scheduled";const d=new Date(value);return Number.isFinite(d.getTime())?new Intl.DateTimeFormat("en-NG",{dateStyle:"medium",timeStyle:"short"}).format(d):"Date to be confirmed";}
function renderAccount(account,membership){accountSummary.replaceChildren();const name=node("h2","",account.trading_name||account.legal_business_name||"Business account");const detail=node("p","", "Account reference: "+account.account_reference+" · Role: "+label(membership.member_role||"owner"));const state=node("span","corporate-status-pill",label(account.account_status)+" · "+label(account.verification_status));state.dataset.state=account.verification_status;accountSummary.append(name,detail,state);const enabled=account.account_status==="active"&&account.verification_status==="verified"&&["owner","business_admin","campaign_manager"].includes(membership.member_role||"owner");form.querySelectorAll("input,select,button").forEach(control=>{if(control.id!=="corporate-refresh")control.disabled=!enabled;});if(!enabled)announce("Your business account must be active and verified, and your role must allow campaign management, before campaign drafts can be created.","info");}
function updateCardBrandingControl(){
  const supported=["digital_gifts","physical_surprises","mixed"].includes(campaignService.value);
  const brandSelected=Boolean(brandSelect.value);
  brandCard.disabled=!(supported&&brandSelected);
  if(brandCard.disabled)brandCard.checked=false;
  brandCardHelp.textContent=!supported
    ?"Company co-branding is available on corporate digital and physical cards. The Rewario identity remains on every card."
    :!brandSelected
      ?"Select an approved brand profile to enable optional company branding on the card."
      :"Your approved company identity will appear on the card alongside Rewario. The Rewario logo is compulsory and must appear on the back of corporate cards.";
}
function renderSelectedBrandPreview(){
  const selected=brands.find(item=>item.id===brandSelect.value);
  brandPreview.replaceChildren();
  if(!selected){brandPreview.hidden=true;updateCardBrandingControl();return;}
  brandPreview.hidden=false;
  if(selected.logo_url){const image=node("img","corporate-brand-preview__logo");image.src=selected.logo_url;image.alt=selected.brand_name+" logo";image.loading="lazy";brandPreview.append(image);}
  const details=node("div","corporate-brand-preview__details");
  details.append(node("strong","",selected.brand_name));
  if(selected.approved_sender_name)details.append(node("span","", "Approved sender name: "+selected.approved_sender_name));
  if(selected.approved_signature)details.append(node("small","",selected.approved_signature));
  details.append(node("span","corporate-status-pill",selected.approved_at?"Approved brand":"Awaiting approval"));
  brandPreview.append(details);
  updateCardBrandingControl();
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
function appendEmpty(root,message){root.replaceChildren(node("p","corporate-empty",message));}
function moneyMinor(value,currency="NGN"){
  try{const amount=BigInt(String(value??"0"));const whole=amount/100n,fraction=String(amount%100n).padStart(2,"0");return currency+" "+new Intl.NumberFormat("en-NG").format(whole)+"."+fraction;}
  catch{return "Amount unavailable";}
}
function renderCorporateOperations(data){
  const budgets=Array.isArray(data.budgets)?data.budgets:[];
  if(!data.permissions?.can_view_finances)appendEmpty(budgetsRoot,"Budget amounts are restricted to authorised finance roles.");
  else if(!budgets.length)appendEmpty(budgetsRoot,"No campaign budgets have been configured.");
  else{budgetsRoot.replaceChildren();const campaignsById=new Map((data.campaigns||[]).map(item=>[item.id,item.campaign_name]));for(const budget of budgets){const card=node("article","corporate-list-item");card.append(node("strong","",campaignsById.get(budget.campaign_id)||"Campaign budget"),node("span","",label(budget.budget_status)));card.append(node("p","", "Allocated: "+moneyMinor(budget.allocated_amount_minor,budget.currency_code)+" · Reserved: "+moneyMinor(budget.reserved_amount_minor,budget.currency_code)));card.append(node("small","", "Spent: "+moneyMinor(budget.spent_amount_minor,budget.currency_code)+" · Released: "+moneyMinor(budget.released_amount_minor,budget.currency_code)));budgetsRoot.append(card);}}
  const approvals=Array.isArray(data.approvals)?data.approvals:[];
  if(!data.permissions?.can_view_approvals)appendEmpty(approvalsRoot,"Approval details are visible to authorised approvers.");
  else if(!approvals.length)appendEmpty(approvalsRoot,"No campaign approval steps are recorded.");
  else{approvalsRoot.replaceChildren();for(const item of approvals){const campaign=(data.campaigns||[]).find(row=>row.id===item.campaign_id);const card=node("article","corporate-list-item");card.append(node("strong","",campaign?.campaign_name||"Campaign approval"),node("span","", "Stage "+item.approval_stage+" · "+label(item.approval_status)));if(item.approval_role)card.append(node("small","",label(item.approval_role)));approvalsRoot.append(card);}}
  const lists=Array.isArray(data.recipient_lists)?data.recipient_lists:[];
  if(!lists.length)appendEmpty(listsRoot,"No recipient lists have been created.");
  else{listsRoot.replaceChildren();for(const item of lists){const card=node("article","corporate-list-item");card.append(node("strong","",item.list_name),node("span","",label(item.recipient_category)+" · "+item.recipient_count+" recipients"));if(item.description)card.append(node("small","",item.description));listsRoot.append(card);}}
  const batches=Array.isArray(data.gift_batches)?data.gift_batches:[];
  if(!batches.length)appendEmpty(batchesRoot,"No gift batches have been created.");
  else{batchesRoot.replaceChildren();for(const item of batches){const card=node("article","corporate-list-item");card.append(node("strong","",item.batch_reference),node("span","",label(item.batch_status)+" · "+label(item.batch_type)));card.append(node("small","",item.successful_items+" successful · "+item.failed_items+" failed · "+item.total_recipients+" recipients"));if(item.total_amount_minor!==undefined)card.append(node("small","",moneyMinor(item.total_amount_minor,item.currency_code)));batchesRoot.append(card);}}
  const imports=Array.isArray(data.recipient_import_jobs)?data.recipient_import_jobs:[];
  if(!imports.length)appendEmpty(importsRoot,"No recipient import jobs have been submitted.");
  else{importsRoot.replaceChildren();for(const item of imports){const card=node("article","corporate-list-item");card.append(node("strong","",label(item.file_format)+" import"),node("span","",label(item.import_status)));card.append(node("small","",item.imported_rows+" imported · "+item.valid_rows+" valid · "+item.invalid_rows+" invalid"));importsRoot.append(card);}}
  const departments=Array.isArray(data.departments)?data.departments:[];
  const roleCounts=data.member_role_counts||{};
  organisationRoot.replaceChildren();
  if(departments.length){for(const item of departments)organisationRoot.append(node("p","corporate-operation-line",item.department_name));}
  else organisationRoot.append(node("p","corporate-empty","No departments have been configured."));
  const roleSummary=Object.entries(roleCounts).map(([role,count])=>label(role)+": "+count).join(" · ");
  if(roleSummary)organisationRoot.append(node("small","", "Active members by role: "+roleSummary));
  const billing=Array.isArray(data.billing_profiles)?data.billing_profiles:[];
  if(!data.permissions?.can_view_finances)appendEmpty(billingRoot,"Billing details are restricted to authorised finance roles.");
  else if(!billing.length)appendEmpty(billingRoot,"No active billing profiles are configured.");
  else{billingRoot.replaceChildren();for(const item of billing){const card=node("article","corporate-list-item");card.append(node("strong","",item.billing_name),node("span","",item.billing_email+" · "+item.currency_code));if(item.is_default)card.append(node("small","","Default billing profile"));billingRoot.append(card);}}
  const events=Array.isArray(data.events)?data.events:[];
  if(!events.length)appendEmpty(eventsRoot,"No corporate activity has been recorded yet.");
  else{eventsRoot.replaceChildren();for(const item of events.slice(0,12)){const card=node("article","corporate-list-item");card.append(node("strong","",label(item.event_type)),node("small","",date(item.created_at)));eventsRoot.append(card);}}
}
function renderCampaigns(campaigns){campaignsRoot.replaceChildren();if(!campaigns.length){campaignsRoot.append(node("p","corporate-empty","Your campaign drafts will appear here."));return;}for(const c of campaigns){const card=node("article","corporate-list-item");const top=node("div","corporate-campaign-top");top.append(node("strong","",c.campaign_name),node("span","corporate-status-pill",label(c.campaign_status)));card.append(top,node("p","",c.campaign_reference+" · "+label(c.campaign_type)+" · "+label(c.gifting_service)));if(c.campaign_description)card.append(node("p","corporate-campaign-description",c.campaign_description));const progress=Object.entries(c.recipient_status_counts||{}).map(([state,count])=>label(state)+": "+count).join(" · ");if(progress)card.append(node("small","",progress));card.append(node("small","", "Planned recipients: "+c.planned_recipient_count+" · "+date(c.starts_at)));if(c.corporate_envelope_branding_enabled)card.append(node("small","corporate-envelope-branding-pill","Company card branding with mandatory Rewario identity"));else card.append(node("small","corporate-envelope-branding-pill","Rewario Signature envelope · Rewario logo retained on card"));campaignsRoot.append(card);}}
async function loadWorkspace(accountId){refresh.disabled=true;try{const data=await getCorporateWorkspace(accountId);current=data;renderAccount(data.account,data.membership||{member_role:"owner"});renderBrands(data.brands);renderCampaigns(data.campaigns);renderCorporateOperations(data);announce("Business workspace loaded.");}catch(error){announce(getPublicErrorMessage(error,"Your business workspace could not be loaded."),"error");}finally{refresh.disabled=false;}}
async function initialise(){try{const user=await getVerifiedUser();if(!user){globalThis.location.replace("/auth/login.html");return;}stopWatching=watchForSignOut(getSupabaseClient(),()=>{stopWatching?.();globalThis.location.replace("/auth/login.html");});accounts=await listMyCorporateAccounts();if(!accounts.length){noAccount.hidden=false;workspace.hidden=true;return;}noAccount.hidden=true;workspace.hidden=false;accountSelect.replaceChildren();for(const account of accounts)accountSelect.append(new Option(account.trading_name||account.legal_business_name||account.account_reference,account.id));await loadWorkspace(accounts[0].id);}catch(error){announce(getPublicErrorMessage(error,"Your business workspace could not be loaded. Please try again."),"error");}}
accountSelect.addEventListener("change",()=>void loadWorkspace(accountSelect.value));
brandSelect.addEventListener("change",renderSelectedBrandPreview);
campaignService.addEventListener("change",()=>{updateCardBrandingControl();updateCorporateDesignFields();});
refresh.addEventListener("click",()=>void loadWorkspace(accountSelect.value));
form.addEventListener("input",()=>{if(!submit.disabled)pendingCampaignIdempotencyKey=null;});
form.addEventListener("submit",async event=>{event.preventDefault();if(submit.disabled||!current)return;const data=new FormData(form);const count=Number(data.get("plannedRecipientCount"));const starts=String(data.get("startsAt")||"");const ends=String(data.get("endsAt")||"");if(starts&&ends&&new Date(ends)<=new Date(starts)){announce("The campaign end date must be after its start date.","error");return;}submit.disabled=true;pendingCampaignIdempotencyKey ||= "corporate-campaign-"+crypto.randomUUID();announce("Saving your campaign draft…");try{
 const giftingService=String(data.get("giftingService"));
 const digitalCardDesignId=String(data.get("digitalCardDesignId")||"")||null;
 const physicalCardDesignId=String(data.get("physicalCardDesignId")||"")||null;
 if((giftingService==="digital_gifts"||giftingService==="mixed")&&!digitalCardDesignId)throw new Error("Choose a digital Value Gift Card design.");
 if((giftingService==="physical_surprises"||giftingService==="mixed")&&!physicalCardDesignId)throw new Error("Choose a physical Rewario Surprises card design.");
 await createCorporateCampaign(accountSelect.value,{idempotencyKey:pendingCampaignIdempotencyKey,campaignName:String(data.get("campaignName")).trim(),campaignType:String(data.get("campaignType")),giftingService,brandProfileId:String(data.get("brandProfileId")||"")||null,digitalCardDesignId,physicalCardDesignId,campaignDescription:String(data.get("campaignDescription")||"").trim(),startsAt:starts?new Date(starts).toISOString():null,endsAt:ends?new Date(ends).toISOString():null,plannedRecipientCount:count,corporateCardBrandingEnabled:brandCard.checked});form.reset();pendingCampaignIdempotencyKey=null;updateCardBrandingControl();await loadWorkspace(accountSelect.value);announce("Your campaign draft has been saved. It has not been approved, funded or sent.","success");}catch(error){announce(getPublicErrorMessage(error,"Your campaign draft could not be saved. Please try again."),"error");}finally{submit.disabled=false;}});
logout.addEventListener("click",async()=>{logout.disabled=true;try{const {error}=await signOut();if(error)throw error;globalThis.location.replace("/auth/login.html");}catch{announce("You could not be signed out. Please try again.","error");logout.disabled=false;}});
await loadCorporateCardDesigns();
updateCorporateDesignFields();
await initialise();
