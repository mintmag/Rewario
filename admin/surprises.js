import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

const $ = (s) => document.querySelector(s);
const statusBox = $("#admin-status"), identity = $("#admin-identity"), signOutButton = $("#admin-sign-out");
const rows = $("#sq-rows"), countLabel = $("#sq-count"), pageLabel = $("#sq-page");
const prev = $("#sq-prev"), next = $("#sq-next"), refresh = $("#sq-refresh");
const statusFilter = $("#sq-status"), paymentFilter = $("#sq-payment");
const policyPanel = $("#sq-delivery-policy-panel"), policyForm = $("#sq-policy-form");
const policyStatus = $("#sq-policy-status"), policyMode = $("#sq-policy-mode");
const routeFields = $("#sq-route-fields"), routeRows = $("#sq-route-rows");
const PAGE_SIZE = 25;
let supabase, offset = 0, total = 0, busy = false;

function announce(message, error = false) { statusBox.textContent = message; statusBox.dataset.kind = error ? "error" : "info"; statusBox.hidden = !message; }
function dateLabel(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-NG", {dateStyle:"medium",timeStyle:"short",timeZone:"Africa/Lagos"}).format(date) : "—";
}
function money(minor, currency) {
  if (!Number.isSafeInteger(minor) || minor < 0 || typeof currency !== "string") return "Unavailable";
  try { return new Intl.NumberFormat("en-NG", {style:"currency",currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(minor/100); }
  catch { return currency + " " + (minor/100).toFixed(2); }
}
async function load() {
  if (busy) return;
  busy = true; refresh.disabled = true; prev.disabled = true; next.disabled = true;
  try {
    const {data,error}=await supabase.auth.getSession();
    if(error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
    const params=new URLSearchParams({limit:String(PAGE_SIZE),offset:String(offset),status:statusFilter.value,payment_status:paymentFilter.value});
    const config=getRuntimeConfig();
    const response=await fetch(config.supabaseUrl.replace(/\/$/,"")+"/functions/v1/admin-surprise-orders?"+params,{
      method:"GET",headers:{Authorization:"Bearer "+data.session.access_token,Accept:"application/json"},
      cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok || payload?.success!==true){const e=new Error(payload?.message||"Surprises orders could not be loaded.");e.status=response.status;throw e;}
    const page=payload.data?.page, orders=payload.data?.orders;
    if(!page || !Array.isArray(orders) || !Number.isSafeInteger(page.total) || page.total<0) throw new Error("The server returned an invalid order page.");
    rows.replaceChildren();
    if(!orders.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=8;td.textContent="No orders match these filters.";tr.append(td);rows.append(tr);}
    for(const order of orders){
      const tr=document.createElement("tr");
      const estimate = order.delivery_estimate_status === "estimated" && order.delivery_estimate_earliest_date && order.delivery_estimate_latest_date
        ? String(order.delivery_estimate_earliest_date) + " – " + String(order.delivery_estimate_latest_date)
        : String(order.delivery_estimate_status || "not calculated").replaceAll("_"," ");
      const values=[order.order_reference,order.order_type,order.order_status,order.payment_status,
        [order.delivery_city,order.delivery_state].filter(Boolean).join(", ") || "—",
        estimate+" · "+String(order.delivery_route_type||"route pending").replaceAll("_"," "),
        money(order.total_amount_minor,order.currency_code),dateLabel(order.created_at)];
      values.forEach((value,index)=>{const td=document.createElement("td");if(index===2||index===3||index===5){const pill=document.createElement("span");pill.className="sq-pill";pill.textContent=String(value??"unknown");td.append(pill);}else td.textContent=String(value??"—");tr.append(td);});
      rows.append(tr);
    }
    total=page.total;countLabel.textContent=total.toLocaleString("en-NG")+" matching orders";
    pageLabel.textContent="Showing "+(total?offset+1:0)+"–"+(offset+orders.length)+" of "+total;
    prev.disabled=offset===0;next.disabled=!page.has_more;announce("Rewario Surprises queue refreshed.");
  } catch(error){announce(error instanceof Error?error.message:"Orders could not be loaded.",true);if(error?.status===401||error?.status===403)rows.replaceChildren();}
  finally{busy=false;refresh.disabled=false;}
}

async function loadDeliveryPolicy() {
  try {
    const {data,error}=await supabase.auth.getSession();
    if(error || !data?.session?.access_token) return;
    const country=$("#sq-policy-country").value.trim().toUpperCase() || "NG";
    const config=getRuntimeConfig();
    const response=await fetch(config.supabaseUrl.replace(/\/$/,"")+"/functions/v1/admin-surprise-delivery-policy?country_code="+encodeURIComponent(country),{
      method:"GET",headers:{Authorization:"Bearer "+data.session.access_token,Accept:"application/json"},
      cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok || payload?.success!==true) {
      if(response.status===403) {
        policyPanel.hidden=false;
        const intro=$("#sq-global-policy-intro"); if(intro) intro.hidden=true;
        policyForm.hidden=true;
        const routeTable=routeRows.closest(".sq-table"); if(routeTable) routeTable.hidden=true;
        policyStatus.hidden=true;
        policyMode.disabled=true;
        $("#sq-policy-country").disabled=true;
        await loadLocalDeliveryZones();
      }
      return;
    }
    policyPanel.hidden=false;
    const policy=payload.data?.policy;
    if(policy) policyMode.value=policy.policy_mode;
    routeFields.hidden=policyMode.value==="same_state_only";
    routeRows.replaceChildren();
    const routes=Array.isArray(payload.data?.routes)?payload.data.routes:[];
    if(!routes.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=5;td.textContent="No inter-state routes configured.";tr.append(td);routeRows.append(tr);}
    for(const route of routes){
      const tr=document.createElement("tr");
      const values=[
        String(route.origin_state_code||"—")+" → "+String(route.destination_state_code||"—"),
        String(route.route_status||"draft"),
        String(route.capacity_status||"not configured"),
        route.delivery_fee_minor===null?"Not set":money(route.delivery_fee_minor,route.currency_code),
        route.minimum_business_days==null||route.maximum_business_days==null?"Not set":String(route.minimum_business_days)+"–"+String(route.maximum_business_days)+" business days"
      ];
      for(const value of values){const td=document.createElement("td");td.textContent=value;tr.append(td);}
      routeRows.append(tr);
    }
    policyStatus.textContent="Current policy: "+(policy?.policy_mode||"not configured")+". Route changes require global approval and operational capacity confirmation.";
    await loadLocalDeliveryZones();
  } catch {
    policyPanel.hidden=true;
  }
}
async function saveDeliveryPolicy(event) {
  event.preventDefault();
  const button=$("#sq-policy-save");
  button.disabled=true;
  policyStatus.textContent="Saving policy securely…";
  try {
    const {data,error}=await supabase.auth.getSession();
    if(error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
    const country=$("#sq-policy-country").value.trim().toUpperCase();
    const mode=policyMode.value;
    const body={country_code:country,policy_mode:mode,reason:$("#sq-policy-reason").value.trim()};
    if(mode==="selected_inter_state_routes"){
      const fee=Number($("#sq-route-fee").value);
      const minDays=Number($("#sq-route-min-days").value);
      const maxDays=Number($("#sq-route-max-days").value);
      if(!$("#sq-route-origin").value.trim()||!$("#sq-route-destination").value.trim()||
         !$("#sq-route-fee").value||!$("#sq-route-min-days").value||!$("#sq-route-max-days").value||
         !body.reason) throw new Error("Complete the route, charge, delivery estimate and reason.");
      if(!Number.isFinite(fee)||fee<0||!Number.isInteger(minDays)||!Number.isInteger(maxDays)||maxDays<minDays) throw new Error("Check the delivery charge and business-day range.");
      body.route={
        origin_state_code:$("#sq-route-origin").value.trim().toUpperCase(),
        destination_state_code:$("#sq-route-destination").value.trim().toUpperCase(),
        delivery_fee_minor:Math.round(fee*100),
        currency_code:$("#sq-route-currency").value.trim().toUpperCase(),
        minimum_business_days:minDays,
        maximum_business_days:maxDays,
        operational_capacity_confirmed:$("#sq-route-capacity").checked
      };
    }
    const config=getRuntimeConfig();
    const response=await fetch(config.supabaseUrl.replace(/\/$/,"")+"/functions/v1/admin-surprise-delivery-policy?country_code="+encodeURIComponent(country),{
      method:"POST",headers:{Authorization:"Bearer "+data.session.access_token,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify(body),cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok||payload?.success!==true) throw new Error(payload?.message||"Delivery policy could not be saved.");
    $("#sq-policy-reason").value="";
    policyStatus.textContent=payload.message||"Delivery policy saved.";
    await loadDeliveryPolicy();
  } catch(error){policyStatus.textContent=error instanceof Error?error.message:"Delivery policy could not be saved.";}
  finally{button.disabled=false;}
}

let localZoneOptions = [];
async function loadLocalDeliveryZones() {
  const select=$("#sq-local-zone-option");
  if(!select) return;
  try {
    const {data,error}=await supabase.auth.getSession();
    if(error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
    const config=getRuntimeConfig();
    const base=config.supabaseUrl.endsWith("/")?config.supabaseUrl.slice(0,-1):config.supabaseUrl;
    const zoneParams=new URLSearchParams();
    const zoneCountry=$("#sq-zone-country")?.value.trim().toUpperCase()||"NG";
    const zoneState=$("#sq-zone-state")?.value.trim().toUpperCase()||"";
    const zoneCity=$("#sq-zone-city")?.value.trim().toLowerCase()||"";
    if(zoneState) { zoneParams.set("country_code",zoneCountry); zoneParams.set("state_code",zoneState); if(zoneCity) zoneParams.set("city_code",zoneCity); }
    const zoneQuery=zoneParams.toString();
    const response=await fetch(base+"/functions/v1/admin-surprise-delivery-zones"+(zoneQuery?"?"+zoneQuery:""),{
      method:"GET",headers:{Authorization:"Bearer "+data.session.access_token,Accept:"application/json"},
      cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok||payload?.success!==true) throw new Error(payload?.message||"Local delivery zones could not be loaded.");
    localZoneOptions=Array.isArray(payload.data?.zones)?payload.data.zones:[];
    select.replaceChildren();
    if(!localZoneOptions.length){select.add(new Option("No delivery zones configured yet",""));return;}
    for(const item of localZoneOptions){
      const zone=Array.isArray(item.zone)?item.zone[0]:item.zone;
      const option=Array.isArray(item.option)?item.option[0]:item.option;
      const label=[zone?.zone_name,zone?.state_code,zone?.city_code,option?.option_name].filter(Boolean).join(" · ");
      select.add(new Option(label,item.id));
    }
    syncLocalZoneForm();
  }catch(error){
    select.replaceChildren(new Option("Unable to load configured zones",""));
    $("#sq-local-zone-status").textContent=error instanceof Error?error.message:"Local delivery zones could not be loaded.";
  }
}
function syncLocalZoneForm(){
  const selected=localZoneOptions.find(item=>item.id===$("#sq-local-zone-option").value);
  if(!selected)return;
  $("#sq-local-zone-available").checked=selected.is_available===true;
  $("#sq-local-zone-capacity").checked=selected.capacity_confirmed===true;
}
async function saveLocalDeliveryZone(event){
  event.preventDefault();
  const button=$("#sq-local-zone-save"), status=$("#sq-local-zone-status");
  button.disabled=true;status.textContent="Updating local delivery capacity…";
  try{
    const {data,error}=await supabase.auth.getSession();
    if(error||!data?.session?.access_token)throw new Error("Your secure session has expired. Sign in again.");
    const config=getRuntimeConfig(),base=config.supabaseUrl.endsWith("/")?config.supabaseUrl.slice(0,-1):config.supabaseUrl;
    const body={zone_option_id:$("#sq-local-zone-option").value,is_available:$("#sq-local-zone-available").checked,capacity_confirmed:$("#sq-local-zone-capacity").checked,reason:$("#sq-local-zone-reason").value.trim()};
    const response=await fetch(base+"/functions/v1/admin-surprise-delivery-zones",{
      method:"POST",headers:{Authorization:"Bearer "+data.session.access_token,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify(body),cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Local delivery capacity could not be updated.");
    $("#sq-local-zone-reason").value="";
    status.textContent=payload.message||"Local delivery capacity updated.";
    await loadLocalDeliveryZones();
  }catch(error){status.textContent=error instanceof Error?error.message:"Local delivery capacity could not be updated.";}
  finally{button.disabled=false;}
}

async function saveDeliveryCalendar(event) {
  event.preventDefault();
  const button=$("#sq-calendar-save"), status=$("#sq-calendar-status");
  button.disabled=true; status.textContent="Saving state delivery calendar…";
  try {
    const {data,error}=await supabase.auth.getSession();
    if(error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
    const country=$("#sq-policy-country").value.trim().toUpperCase() || "NG";
    const state=$("#sq-calendar-state").value.trim().toUpperCase();
    const city=$("#sq-calendar-city").value.trim().toLowerCase()||"*";
    const min=Number($("#sq-calendar-prep-min").value), max=Number($("#sq-calendar-prep-max").value);
    const working=[...document.querySelectorAll('input[name="sq-working-day"]:checked')].map(el=>Number(el.value));
    const exceptions=$("#sq-calendar-holidays").value.split("\n").map(line=>line.trim()).filter(Boolean).map(line=>{
      const parts=line.split("|"); if(parts.length<2) throw new Error("Each holiday must use YYYY-MM-DD | Name.");
      return {exception_date:parts[0].trim(),exception_name:parts.slice(1).join("|").trim(),is_working_day:false};
    });
    if(!state||!city||!working.length||!Number.isInteger(min)||!Number.isInteger(max)||min<0||max<min) throw new Error("Complete the state, working days and valid preparation range.");
    const body={reason:$("#sq-calendar-reason").value.trim(),timezone_name:$("#sq-calendar-timezone").value.trim(),order_cutoff_local:$("#sq-calendar-cutoff").value,preparation_minimum_business_days:min,preparation_maximum_business_days:max,working_days:working,exceptions};
    const config=getRuntimeConfig();
    const response=await fetch((config.supabaseUrl.endsWith("/") ? config.supabaseUrl.slice(0,-1) : config.supabaseUrl)+"/functions/v1/admin-surprise-delivery-calendar?country_code="+encodeURIComponent(country)+"&state_code="+encodeURIComponent(state)+"&city_code="+encodeURIComponent(city),{
      method:"POST",headers:{Authorization:"Bearer "+data.session.access_token,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify(body),cache:"no-store",credentials:"omit",redirect:"error"
    });
    const payload=await response.json();
    if(!response.ok||payload?.success!==true) throw new Error(payload?.message||"Delivery calendar could not be saved.");
    $("#sq-calendar-reason").value="";
    status.textContent=payload.message||"City-wide delivery calendar saved.";
  } catch(error){status.textContent=error instanceof Error?error.message:"Delivery calendar could not be saved.";}
  finally{button.disabled=false;}
}

async function start(){
  try{supabase=getSupabaseClient();const {data,error}=await supabase.auth.getUser();if(error||!data?.user){identity.textContent="Not signed in";announce("Sign in with an authorised administrator account.",true);return;}identity.textContent=data.user.email||"Authenticated administrator";signOutButton.hidden=false;await loadDeliveryPolicy();await load();}
  catch(error){announce(error instanceof Error?error.message:"Administration could not start.",true);}
}
refresh.addEventListener("click",()=>load());
policyMode.addEventListener("change",()=>{routeFields.hidden=policyMode.value==="same_state_only";});
$("#sq-policy-country").addEventListener("change",()=>loadDeliveryPolicy());
policyForm.addEventListener("submit",saveDeliveryPolicy);
$("#sq-calendar-form")?.addEventListener("submit",saveDeliveryCalendar);
$("#sq-local-zone-option")?.addEventListener("change",syncLocalZoneForm);
$("#sq-zone-load")?.addEventListener("click",loadLocalDeliveryZones);
$("#sq-zone-state")?.addEventListener("change",loadLocalDeliveryZones);
$("#sq-zone-city")?.addEventListener("change",loadLocalDeliveryZones);
$("#sq-local-zone-form")?.addEventListener("submit",saveLocalDeliveryZone);
statusFilter.addEventListener("change",()=>{offset=0;load();});
paymentFilter.addEventListener("change",()=>{offset=0;load();});
prev.addEventListener("click",()=>{offset=Math.max(0,offset-PAGE_SIZE);load();});
next.addEventListener("click",()=>{if(offset+PAGE_SIZE<total){offset+=PAGE_SIZE;load();}});
signOutButton.addEventListener("click",async()=>{signOutButton.disabled=true;try{await signOut();globalThis.location.assign("/auth/login.html");}catch{announce("Sign out could not be confirmed. Close this tab after ending your session.",true);signOutButton.disabled=false;}});
start();
