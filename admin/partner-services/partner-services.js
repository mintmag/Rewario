import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";
const alertBox=document.querySelector("#partner-alert"),identity=document.querySelector("#partner-identity"),signOut=document.querySelector("#partner-sign-out"),results=document.querySelector("#partner-results"),summaryRoot=document.querySelector("#partner-summary"),providerRoot=document.querySelector("#partner-provider-list"),categoryRoot=document.querySelector("#partner-category-list"),search=document.querySelector("#partner-search");
let client,config,providers=[];
function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=String(text);return el;}
function announce(message,kind="info"){alertBox.textContent=message;alertBox.dataset.kind=kind;}
function label(value){return String(value||"—").replaceAll("_"," ").replace(/\b\w/g,x=>x.toUpperCase());}
function date(value){return value?new Intl.DateTimeFormat("en-NG",{dateStyle:"medium",timeZone:"Africa/Lagos"}).format(new Date(value)):"—";}
async function token(){const {data}=await client.auth.getSession();if(!data?.session?.access_token)throw new Error("Your session has expired. Sign in again.");return data.session.access_token;}
async function load(){const response=await fetch(new URL("/functions/v1/admin-partner-services-directory",config.supabaseUrl),{method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},body:"{}",cache:"no-store",credentials:"omit",redirect:"error"});let payload;try{payload=await response.json();}catch{throw new Error("The partner directory returned an unreadable response.");}if(!response.ok||payload?.success!==true){const error=new Error(payload?.message||"The partner directory could not be loaded.");error.status=response.status;throw error;}return payload.data;}
function renderSummary(summary){const values=[["Providers",summary.provider_count],["Active providers",summary.active_provider_count],["Approved providers",summary.approved_provider_count],["Integrations",summary.integration_count],["Healthy integrations",summary.healthy_integration_count],["Published offers",summary.published_offer_count]];summaryRoot.replaceChildren(...values.map(([name,value])=>{const card=node("article","partner-summary-card");card.append(node("span","",name),node("strong","",value));return card;}));}
async function applyAvailabilityAction(targetType,targetId,actionCode,updatedAt,reason,button){
 if(reason.trim().length<20){announce("Enter a reason of at least 20 characters before changing availability.","warning");return;}
 button.disabled=true;button.textContent="Saving…";
 try{
  const {data:sessionData}=await client.auth.getSession();
  if(!sessionData?.session?.access_token)throw new Error("Your session has expired. Sign in again.");
  const response=await fetch(new URL("/functions/v1/admin-partner-service-availability",config.supabaseUrl),{
   method:"POST",headers:{Authorization:"Bearer "+sessionData.session.access_token,"Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},
   body:JSON.stringify({target_type:targetType,target_id:targetId,action_code:actionCode,reason:reason.trim(),expected_updated_at:updatedAt}),
   cache:"no-store",credentials:"omit",redirect:"error"
  });
  let payload;try{payload=await response.json();}catch{throw new Error("The action returned an unreadable response.");}
  if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"The action could not be completed.");
  announce("Availability change saved and recorded in the audit log.","success");
  render(await load());
 }catch(error){announce(error.message,"error");button.disabled=false;button.textContent=actionCode==="offer_paused"?"Pause offer":actionCode==="offer_resumed"?"Resume offer":actionCode==="integration_disabled"?"Disable integration":"Enable integration";}
}
function actionControls(targetType,item,actionCode){
 const box=node("div","partner-action-controls");
 const reason=document.createElement("input");reason.type="text";reason.maxLength=1000;reason.minLength=20;reason.placeholder="Reason for this change (at least 20 characters)";reason.setAttribute("aria-label","Reason for "+actionCode.replaceAll("_"," "));
 const button=node("button","admin-button admin-button--secondary",actionCode==="offer_paused"?"Pause offer":actionCode==="offer_resumed"?"Resume offer":actionCode==="integration_disabled"?"Disable integration":"Enable integration");button.type="button";
 button.addEventListener("click",()=>void applyAvailabilityAction(targetType,item.id,actionCode,item.updated_at,reason.value,button));
 box.append(reason,button);return box;
}
function renderProviders(){
 const query=search.value.trim().toLowerCase();const visible=providers.filter(p=>(p.provider_name+" "+p.provider_code).toLowerCase().includes(query));providerRoot.replaceChildren();
 if(!visible.length){providerRoot.append(node("p","partner-empty","No partner providers match this search."));return;}
 for(const provider of visible){
  const card=node("article","admin-panel partner-provider-card");
  const heading=node("div","partner-provider-heading");const title=node("div","");title.append(node("p","admin-eyebrow",provider.provider_code),node("h3","",provider.provider_name),node("p","partner-provider-description",provider.public_description||"No public description supplied."));heading.append(title);
  const state=node("div","partner-status-stack");state.append(node("span","partner-status",label(provider.provider_status)),node("span","partner-status partner-status--muted",label(provider.verification_status)));heading.append(state);card.append(heading);
  const details=node("div","partner-detail-grid");details.append(node("span","","Type: "+label(provider.provider_type)),node("span","","Country: "+(provider.registration_country_code||"—")),node("span","","Website: "+(provider.website_url||"Not supplied")));card.append(details);
  const integrations=node("section","partner-subsection");integrations.append(node("h4","","Integrations"));
  if(!provider.integrations.length)integrations.append(node("p","partner-empty","No integration records."));
  for(const item of provider.integrations){const row=node("div","partner-integration");const info=node("div","");info.append(node("strong","",item.integration_name),node("small","",label(item.integration_type)+" · "+label(item.environment)+" · "+label(item.authentication_method)));if(Array.isArray(item.supported_operations)&&item.supported_operations.length)info.append(node("small","",item.supported_operations.map(label).join(" · ")));row.append(info);const badges=node("div","partner-badges");badges.append(node("span","partner-status",label(item.integration_status)),node("span","partner-status partner-status--muted","Health: "+label(item.health_status)),node("span","partner-secret-state",item.credentials_configured?"Credentials configured":"Credentials pending"));if(item.webhook_secret_configured)badges.append(node("span","partner-secret-state","Webhook secret configured"));row.append(badges);const timing=node("small","partner-timing","Last health check: "+date(item.last_health_check_at));row.append(timing);if(item.integration_status==="disabled")row.append(actionControls("integration",item,"integration_enabled"));else row.append(actionControls("integration",item,"integration_disabled"));integrations.append(row);}
  card.append(integrations);
  const agreements=node("section","partner-subsection");agreements.append(node("h4","","Agreements"));
  if(!provider.agreements.length)agreements.append(node("p","partner-empty","No agreement records."));
  for(const item of provider.agreements){const row=node("div","partner-simple-row");row.append(node("strong","",item.agreement_reference),node("span","",label(item.agreement_type)+" · "+label(item.agreement_status)),node("small","",date(item.effective_from)+" – "+date(item.effective_until)));agreements.append(row);}
  card.append(agreements);
  const offers=node("section","partner-subsection");offers.append(node("h4","","Service offers"));
  if(!provider.offers.length)offers.append(node("p","partner-empty","No service offers."));
  for(const item of provider.offers){const row=node("div","partner-simple-row");row.append(node("strong","",item.offer_name),node("span","",label(item.offer_status)+" · "+label(item.fulfilment_type)+" · "+label(item.booking_mode)));const requirements=[];if(item.requires_customer_details)requirements.push("Customer details");if(item.requires_identity_verification)requirements.push("Identity check");if(item.requires_provider_confirmation)requirements.push("Provider confirmation");if(item.cancellation_supported)requirements.push("Cancellation");if(item.refund_supported)requirements.push("Refund");row.append(node("small","",requirements.length?requirements.join(" · "):"No additional requirements recorded"));if(item.offer_status==="paused")row.append(actionControls("offer",item,"offer_resumed"));else if(item.offer_status==="published"||item.offer_status==="pending_review")row.append(actionControls("offer",item,"offer_paused"));for(const availability of item.availability||[])row.append(node("small","partner-availability",label(availability.availability_status)+" · "+[availability.country_code,availability.state_code,availability.city_code].filter(Boolean).join(" / ")));offers.append(row);}
  card.append(offers);providerRoot.append(card);
 }
}
function render(data){providers=data.providers||[];renderSummary(data.summary);renderProviders();categoryRoot.replaceChildren();for(const item of data.categories||[]){const chip=node("span","partner-category",item.category_name+" · "+label(item.service_type));if(!item.is_active)chip.classList.add("is-inactive");categoryRoot.append(chip);}results.hidden=false;identity.textContent="Global Super Admin";announce("Partner service governance directory loaded. Credentials are not exposed.","success");}
async function init(){try{config=getRuntimeConfig();client=getSupabaseClient();const {data}=await client.auth.getSession();if(!data?.session?.access_token){identity.textContent="Sign-in required";announce("Sign in with your global Super Admin account to view partner services.","warning");return;}signOut.hidden=false;identity.textContent="Authenticated — verifying role scope";render(await load());}catch(error){if(error.status===403)identity.textContent="Access restricted";announce(error.message,"error");}}
search.addEventListener("input",renderProviders);signOut.addEventListener("click",async()=>{await client.auth.signOut();location.href="/";});void init();
