import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";
const alertBox=document.querySelector("#payment-alert"),identity=document.querySelector("#payment-identity"),signOut=document.querySelector("#payment-sign-out"),workspace=document.querySelector("#payment-workspace"),routeRoot=document.querySelector("#payment-route-list"),countrySelect=document.querySelector("#payment-country"),registerForm=document.querySelector("#gateway-register-form"),refreshButton=document.querySelector("#payment-refresh"),refundRoot=document.querySelector("#refund-request-list"),refundAlert=document.querySelector("#refund-alert"),refundRefresh=document.querySelector("#refund-refresh");
let client,config,routes=[],providers=[],countries=[];
function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=String(text);return el;}
function announce(message,kind="info"){alertBox.textContent=message;alertBox.dataset.kind=kind;}
function title(value){return String(value||"—").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());}
async function token(){const {data}=await client.auth.getSession();if(!data?.session?.access_token)throw new Error("Your session has expired. Sign in again.");return data.session.access_token;}
async function api(body,method="POST"){const response=await fetch(new URL("/functions/v1/admin-payment-providers",config.supabaseUrl),{method,headers:{Authorization:"Bearer "+await token(),Accept:"application/json","Content-Type":"application/json",...(body?{"Idempotency-Key":crypto.randomUUID()}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"});let payload;try{payload=await response.json();}catch{throw new Error("The payment gateway service returned an unreadable response.");}if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"The payment gateway request failed.");return payload.data;}
function renderCountries(){countrySelect.replaceChildren(node("option","","Select country"));for(const country of countries.filter(c=>c.is_active)){const option=node("option","",country.iso2+" — "+country.name);option.value=country.id;countrySelect.append(option);}}
function reasonInput(){const wrap=node("label","","Reason for this change (minimum 20 characters)");const input=document.createElement("input");input.type="text";input.minLength=20;input.maxLength=1000;input.placeholder="Enter a clear operational reason";wrap.append(input);return {wrap,input};}
async function routeAction(route,action,enabled,reason,button){if(reason.trim().length<20){announce("A reason of at least 20 characters is required.","warning");return;}button.disabled=true;button.textContent="Saving…";try{await api({action,provider_config_id:route.id,...(action==="set_enabled"?{enabled}:{}),reason:reason.trim(),expected_updated_at:route.updated_at});announce("Gateway configuration saved and audited.","success");await load();}catch(error){announce(error.message,"error");button.disabled=false;button.textContent=action==="set_primary"?"Make primary":enabled?"Enable route":"Disable route";}}
function renderRoutes(){routeRoot.replaceChildren();if(!routes.length){routeRoot.append(node("p","payment-empty","No payment gateway routes are registered yet."));return;}for(const route of routes){const card=node("article","payment-route-card");const heading=node("div","payment-route-heading"),titleBox=node("div","");titleBox.append(node("p","admin-eyebrow",route.provider_code),node("h3","",route.provider_name),node("p","payment-route-meta",(countries.find(c=>c.id===route.country_id)?.iso2||"—")+" · "+route.currency_code+" · "+title(route.payment_method)));heading.append(titleBox);card.append(heading);const badges=node("div","payment-badges");badges.append(node("span","payment-status"+(route.is_primary?" payment-status--primary":""),route.is_primary?"PRIMARY":"Secondary route"),node("span","payment-status"+(route.is_enabled?"":" payment-status--off"),route.is_enabled?"Enabled":"Disabled"),node("span","payment-status"+(route.maintenance_mode?" payment-status--off":" payment-status--muted"),route.maintenance_mode?"Maintenance mode":"Normal operation"),node("span","payment-status"+(route.credential_secret_configured?"":" payment-status--off"),route.credential_secret_configured?"Server secret configured":"Server secret missing"),node("span","payment-status"+(route.adapter_available?"":" payment-status--off"),route.adapter_available?"Adapter installed":"Adapter not installed"));card.append(badges);const details=node("p","payment-route-meta","Minimum: "+(route.minimum_amount_minor??"Not set")+" minor units · Maximum: "+(route.maximum_amount_minor??"Not set")+" minor units · Priority: "+route.priority);card.append(details);const provider=providers.find(p=>p.id===route.provider_id);if(!provider?.is_active||provider.maintenance_mode||!route.supports_collections)card.append(node("p","payment-route-meta","Gateway is inactive, under maintenance or not collection-capable."));
const action=node("div","payment-action");const reason=reasonInput();action.append(reason.wrap);const ready=route.adapter_available&&route.credential_secret_configured&&route.provider_active&&!route.provider_maintenance_mode&&route.supports_collections&&!route.maintenance_mode;
if(!route.is_enabled){const enable=node("button","admin-button admin-button--secondary","Enable route");enable.type="button";enable.disabled=!ready;enable.addEventListener("click",()=>void routeAction(route,"set_enabled",true,reason.input.value,enable));action.append(enable);}else{const disable=node("button","admin-button admin-button--secondary",route.is_primary?"Switch primary first":"Disable route");disable.type="button";disable.disabled=route.is_primary;disable.addEventListener("click",()=>void routeAction(route,"set_enabled",false,reason.input.value,disable));action.append(disable);}
const primary=node("button","admin-button",route.is_primary?"Current primary":"Make primary");primary.type="button";primary.disabled=route.is_primary||!route.is_enabled||!ready;primary.addEventListener("click",()=>void routeAction(route,"set_primary",true,reason.input.value,primary));action.append(primary);card.append(action);routeRoot.append(card);}}
async function refundApi(body,method="POST"){
const response=await fetch(new URL("/functions/v1/admin-digital-gift-product-refunds",config.supabaseUrl),{method,headers:{Authorization:"Bearer "+await token(),Accept:"application/json","Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"});
let payload;try{payload=await response.json();}catch{throw new Error("The refund review service returned an unreadable response.");}
if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"The refund review request failed.");return payload.data;
}
function refundMoney(amount,currency){return new Intl.NumberFormat("en-NG",{style:"currency",currency:currency||"NGN"}).format(Number(amount||0)/100);}
function renderRefunds(refunds){
refundRoot.replaceChildren();
if(!refunds.length){refundRoot.append(node("p","payment-empty","No merchant product refund requests are currently waiting for review."));return;}
for(const refund of refunds){
const card=node("article","payment-refund-card");
const heading=node("div","payment-route-heading");
const titleBox=node("div","");
titleBox.append(node("p","admin-eyebrow",refund.provider_code+" · "+refund.request_reference),node("h3","",refund.product?.product_name||"Merchant product gift refund"),node("p","payment-route-meta",[refund.merchant?.public_display_name,refund.store?.store_name,refund.gift?.gift_reference].filter(Boolean).join(" · ")));
heading.append(titleBox,node("span","payment-status"+(refund.status==="processed"?" payment-status--primary":refund.status==="manual_review"?" payment-status--off":""),title(refund.status)));
card.append(heading);
card.append(node("p","payment-route-meta","Refund amount: "+refundMoney(refund.amount_minor,refund.currency_code)+" · Order: "+title(refund.order_status)+" · Recipient: "+(refund.gift?.recipient_name||"—")));
card.append(node("p","payment-route-meta","Reason: "+refund.reason));
card.append(node("p","payment-route-meta","Provider refund capability: "+(refund.provider?.supports_refunds?"enabled":"disabled")+" · Provider status: "+(refund.provider_status||"not submitted")));
card.append(node("p","payment-route-meta","Internal refund reference: "+refund.request_reference+(refund.external_refund_reference?" · External reference: "+refund.external_refund_reference:"")));
if(refund.status!=="processed"&&refund.status!=="cancelled"){
card.append(node("p","payment-footnote","Provider submission is not automated in this release. Complete the refund in the provider dashboard, then record the provider reference and confirm only after evidence shows the refund is complete."));
const actions=node("div","payment-refund-actions");
const addAction=(label,action)=>{
const button=node("button","admin-button admin-button--secondary",label);button.type="button";
button.addEventListener("click",()=>void processRefundAction(refund,action,button));actions.append(button);
};
if(["pending","manual_review","failed"].includes(refund.status)) addAction("Record provider submission","mark_submitted");
if(refund.status==="submitted") addAction("Mark processing","mark_processing");
if(["submitted","processing"].includes(refund.status)){
addAction("Confirm refund processed","confirm_processed");
addAction("Mark failed","mark_failed");
addAction("Return to review","return_to_review");
}
if(actions.childElementCount) card.append(actions);
}else if(refund.status==="processed"){
card.append(node("p","payment-footnote","Refund marked complete after provider evidence was recorded."));
}
refundRoot.append(card);
}
}
async function loadRefunds(){
refundAlert.textContent="Loading merchant product refund requests…";
const data=await refundApi(null,"GET");
renderRefunds(data.refunds||[]);
refundAlert.textContent=(data.refunds||[]).length+" refund request(s) loaded. Provider capability flags are respected; no refund is assumed complete without evidence.";
}
async function processRefundAction(refund,action,button){
let externalReference="",note="",confirmedAmountMinor="";
if(["mark_submitted","confirm_processed"].includes(action)){
externalReference=globalThis.prompt(action==="mark_submitted"?"Enter the provider refund reference after submitting the refund in the provider dashboard:":"Enter the provider evidence reference confirming the refund has completed:")?.trim()||"";
if(externalReference.length<4){refundAlert.textContent="A valid provider or evidence reference is required.";return;}
if(action==="confirm_processed"){
const amountText=globalThis.prompt("Enter the exact refund amount confirmed by the provider, in naira (for example 59000.00):")?.trim()||"";
const amount=Number(amountText);
if(!Number.isFinite(amount)||amount<=0||!Number.isSafeInteger(Math.round(amount*100))||Math.abs(amount*100-Math.round(amount*100))>0.000001){refundAlert.textContent="Enter a valid refund amount with no more than two decimal places.";return;}
confirmedAmountMinor=String(Math.round(amount*100));
}
}
note=globalThis.prompt("Enter the administrative review note (at least five characters):")?.trim()||"";
if(note.length<5){refundAlert.textContent="A review note of at least five characters is required.";return;}
button.disabled=true;button.textContent="Saving…";
try{
await refundApi({refundRequestId:refund.id,action,externalReference,note,confirmedAmountMinor});
refundAlert.textContent=action==="confirm_processed"?"Refund marked complete and the gift/order/payment records were reconciled.":"Refund review status updated.";
await loadRefunds();
}catch(error){refundAlert.textContent=error.message||"The refund action could not be completed.";button.disabled=false;button.textContent="Retry action";}
}
async function load(){const data=await api(null,"GET");providers=data.providers||[];routes=data.routes||[];countries=data.countries||[];renderCountries();renderRoutes();}
registerForm.addEventListener("submit",async event=>{event.preventDefault();const button=registerForm.querySelector('button[type="submit"]');button.disabled=true;button.textContent="Registering…";const form=new FormData(registerForm);const body={action:"register_gateway_route",provider_code:String(form.get("provider_code")).trim(),provider_name:String(form.get("provider_name")).trim(),provider_description:String(form.get("provider_description")).trim(),country_id:String(form.get("country_id")),currency_code:String(form.get("currency_code")),payment_method:String(form.get("payment_method")),credential_secret_name:String(form.get("credential_secret_name")).trim(),reason:String(form.get("reason")).trim()};try{await api(body);registerForm.reset();announce("Gateway route registered. It remains disabled and non-primary until its adapter and secret are ready.","success");await load();}catch(error){announce(error.message,"error");}finally{button.disabled=false;button.textContent="Register disabled gateway route";}});
refreshButton.addEventListener("click",()=>void Promise.all([load(),loadRefunds()]).then(()=>announce("Gateway registry and refund queue refreshed.","success")).catch(e=>announce(e.message,"error")));
refundRefresh.addEventListener("click",()=>void loadRefunds().catch(e=>refundAlert.textContent=e.message));
signOut.addEventListener("click",async()=>{await client.auth.signOut();location.replace("/auth/login.html");});
async function start(){try{config=getRuntimeConfig();client=getSupabaseClient();const {data}=await client.auth.getUser();if(!data?.user)throw new Error("Sign in to access payment gateway management.");identity.textContent=data.user.email||"Authenticated administrator";signOut.hidden=false;await load();await loadRefunds();workspace.hidden=false;announce("Payment gateway registry and refund review queue loaded. Changes require the manage payment integrations permission.","success");}catch(error){announce(error.message,"error");identity.textContent="Access not verified";}}
void start();