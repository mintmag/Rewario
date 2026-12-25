import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";

const alertBox=document.querySelector("#reports-alert");
const identity=document.querySelector("#reports-identity");
const signOut=document.querySelector("#reports-sign-out");
const fromInput=document.querySelector("#reports-from");
const toInput=document.querySelector("#reports-to");
const runButton=document.querySelector("#reports-run");
const exportButton=document.querySelector("#reports-export");
const status=document.querySelector("#reports-status");
const results=document.querySelector("#reports-results");
const metrics=document.querySelector("#reports-metrics");
const dailyBody=document.querySelector("#reports-daily");
const periodLabel=document.querySelector("#reports-period-label");
let client,config,lastReport=null;

function node(tag,className,text){const element=document.createElement(tag);if(className)element.className=className;if(text!==undefined)element.textContent=String(text);return element;}
function announce(message,kind="info"){alertBox.textContent=message;alertBox.dataset.kind=kind;}
function localDateInput(date){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Lagos",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);const value=Object.fromEntries(parts.map(part=>[part.type,part.value]));return value.year+"-"+value.month+"-"+value.day;}
function formatDate(value){return new Intl.DateTimeFormat("en-NG",{dateStyle:"medium",timeZone:"Africa/Lagos"}).format(new Date(value));}
async function accessToken(){const {data}=await client.auth.getSession();if(!data?.session?.access_token)throw new Error("Your session has expired. Sign in again.");return data.session.access_token;}
function metric(label,value,note){const card=node("article","reports-metric");card.append(node("span","reports-metric__label",label),node("strong","reports-metric__value",Number.isFinite(Number(value))?new Intl.NumberFormat("en-NG",{maximumFractionDigits:2}).format(Number(value)):"—"));if(note)card.append(node("small","reports-metric__note",note));return card;}
function renderReport(data){
 const summary=data.summary;
 const cards=[
  ["Tickets created",summary.tickets_total,"Selected reporting period"],
  ["SLA tracked",summary.sla_tracked,"Tickets with an SLA milestone"],
  ["First-response breaches",summary.first_response_breached,"Missed first-response deadlines"],
  ["Resolution breaches",summary.resolution_breached,"Missed resolution deadlines"],
  ["Average first response",summary.avg_first_response_minutes??"—","Minutes"],
  ["Average resolution",summary.avg_resolution_minutes??"—","Minutes"],
  ["Currently open",summary.currently_open,"Tickets created in this period"],
  ["Currently paused",summary.currently_paused,"Waiting for customer"],
  ["First-response warnings",summary.first_response_warnings,"Staff-only warnings"],
  ["Resolution warnings",summary.resolution_warnings,"Staff-only warnings"]
 ];
 metrics.replaceChildren(...cards.map(item=>metric(...item)));
 dailyBody.replaceChildren();
 for(const day of data.daily){
  const row=document.createElement("tr");
  for(const value of [day.date,day.tickets,day.first_response_breaches,day.resolution_breaches])row.append(node("td","",value));
  dailyBody.append(row);
 }
 if(!data.daily.length){const row=document.createElement("tr"),cell=node("td","reports-empty","No tickets were created during this period.");cell.colSpan=4;row.append(cell);dailyBody.append(row);}
 periodLabel.textContent=formatDate(data.from)+" – "+formatDate(new Date(new Date(data.to).getTime()-1))+" (WAT)";
 results.hidden=false;
 exportButton.disabled=false;
}
async function loadReport(){
 const from=fromInput.value,to=toInput.value;
 if(!from||!to||from>to){announce("Choose a valid start and end date.","error");return;}
 const fromDate=new Date(from+"T00:00:00+01:00"),toDate=new Date(to+"T00:00:00+01:00");toDate.setDate(toDate.getDate()+1);
 if(toDate-fromDate>90*24*60*60*1000){announce("Reports can cover no more than 90 days.","error");return;}
 runButton.disabled=true;exportButton.disabled=true;status.textContent="Loading aggregate SLA performance…";results.hidden=true;
 try{
  const url=new URL("/functions/v1/admin-support-sla-report",config.supabaseUrl);
  url.searchParams.set("from",fromDate.toISOString());url.searchParams.set("to",toDate.toISOString());
  const response=await fetch(url.href,{headers:{Authorization:"Bearer "+await accessToken(),Accept:"application/json"},cache:"no-store",credentials:"omit",redirect:"error"});
  let payload;try{payload=await response.json();}catch{throw new Error("The report service returned an unreadable response.");}
  if(!response.ok||payload?.success!==true){const error=new Error(payload?.message||"The report could not be loaded.");error.status=response.status;throw error;}
  if(!payload.data?.summary||!Array.isArray(payload.data.daily))throw new Error("The report returned incomplete aggregate data.");
  lastReport=payload.data;renderReport(lastReport);identity.textContent="Global Super Admin";status.textContent="Report generated successfully.";announce("Global Super Admin report loaded.","success");
 }catch(error){
  lastReport=null;exportButton.disabled=true;status.textContent=error.message;
  if(error.status===403)identity.textContent="Access restricted";announce(error.status===403?"This report is restricted to the global Super Admin.":error.message,"error");
 }finally{runButton.disabled=false;}
}
function exportCsv(){
 if(!lastReport)return;
 const rows=[
  ["Date (WAT)","Tickets","First-response breaches","Resolution breaches"],
  ...lastReport.daily.map(day=>[day.date,day.tickets,day.first_response_breaches,day.resolution_breaches])
 ];
 const csv=rows.map(row=>row.map(value=>'"'+String(value??"").replaceAll('"','""')+'"').join(",")).join("\r\n");
 const blob=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"});
 const url=URL.createObjectURL(blob);
 const link=document.createElement("a");link.href=url;link.download="rewario-support-sla-"+fromInput.value+"-to-"+toInput.value+".csv";
 document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function init(){
 try{
  config=getRuntimeConfig();client=getSupabaseClient();
  const {data}=await client.auth.getSession();
  if(!data?.session?.access_token){identity.textContent="Sign-in required";announce("Sign in with your global Super Admin account to access reports.","warning");return;}
  identity.textContent="Authenticated — verifying reporting scope";signOut.hidden=false;
  const today=new Date(),monthAgo=new Date(today);monthAgo.setDate(monthAgo.getDate()-29);
  fromInput.value=localDateInput(monthAgo);toInput.value=localDateInput(today);
  await loadReport();
 }catch(error){announce(error.message,"error");}
}
runButton.addEventListener("click",loadReport);
exportButton.addEventListener("click",exportCsv);
signOut.addEventListener("click",async()=>{await client.auth.signOut();location.href="/";});
void init();
