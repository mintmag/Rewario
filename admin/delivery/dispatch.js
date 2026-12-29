import { getSupabaseClient } from "/js/supabase.js";
import { getPublicErrorMessage } from "/js/error-handler.js";
import { getRuntimeConfig } from "/js/config.js";

const $=(selector)=>document.querySelector(selector);
const form=$("#dispatch-form"), status=$("#dispatch-status"), parcelSelect=$("#dispatch-parcel");
const providerSelect=$("#dispatch-provider"),agentSelect=$("#dispatch-agent"),submit=$("#dispatch-submit");
let providers=[],agents=[],busy=false;
function announce(message,kind="info"){status.textContent=message;status.dataset.kind=kind;status.hidden=!message;}
function option(value,label){const item=document.createElement("option");item.value=value;item.textContent=label;return item;}
async function call(method="GET",body){
 const {data,error}=await getSupabaseClient().auth.getSession(),token=data?.session?.access_token;
 if(error||!token)throw new Error("Your administrator session has expired.");
 const config=getRuntimeConfig();
 const url=config.supabaseUrl;
 if(!url)throw new Error("Rewario service configuration is unavailable.");
 const response=await fetch(url.replace(/\/$/,"")+"/functions/v1/admin-surprise-delivery-dispatch",{
  method,headers:{Authorization:"Bearer "+token,Accept:"application/json",...(body?{"Content-Type":"application/json"}:{})},
  ...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"
 });
 const payload=await response.json();
 if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Dispatch operation failed.");
 return payload.data;
}
function renderAgents(){
 const provider=providerSelect.value;
 agentSelect.replaceChildren(option("","Select approved agent"));
 for(const agent of agents.filter(x=>x.provider_id===provider))agentSelect.append(option(agent.id,agent.agent_reference+" · "+agent.display_name));
 $("#dispatch-agent-note").textContent=provider?"Only approved agents belonging to the selected provider are shown.":"Select a provider to see its approved agents.";
}
async function load(){
 submit.disabled=true;announce("Loading eligible parcels and approved delivery resources…");
 try{
  const data=await call();
  providers=data.providers||[];agents=data.agents||[];
  parcelSelect.replaceChildren(option("","Select a ready parcel"));
  for(const p of data.parcels||[])parcelSelect.append(option(p.id,p.parcel_reference+" · "+p.order_reference+" · "+p.fulfilment_status.replaceAll("_"," ")));
  providerSelect.replaceChildren(option("","Select approved provider"));
  for(const p of providers)providerSelect.append(option(p.id,p.legal_name+" ("+p.provider_reference+")"));
  renderAgents();
  announce((data.parcels||[]).length+" eligible parcels and "+providers.length+" dispatch-enabled providers loaded.");
 }catch(error){announce(getPublicErrorMessage(error,"Dispatch resources could not be loaded."),"error");parcelSelect.replaceChildren(option("","Dispatch resources unavailable"));}
 finally{submit.disabled=false;}
}
providerSelect.addEventListener("change",renderAgents);
form.addEventListener("submit",async(event)=>{
 event.preventDefault();if(busy)return;
 if(!parcelSelect.value||!providerSelect.value||!agentSelect.value){announce("Select a parcel, provider and agent before assigning.","error");return;}
 busy=true;submit.disabled=true;
 try{const result=await call("POST",{parcel_id:parcelSelect.value,provider_id:providerSelect.value,agent_id:agentSelect.value});announce("Delivery assigned: "+result.job_reference+". The agent must accept custody before collection is recorded.");form.reset();renderAgents();await load();}
 catch(error){announce(getPublicErrorMessage(error,"Delivery could not be assigned."),"error");}
 finally{busy=false;submit.disabled=false;}
});
await load();
