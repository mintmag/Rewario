import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";

const alertBox=document.getElementById("vtu-alert");
const identity=document.getElementById("admin-identity");
const panel=document.getElementById("vtu-panel");
const rows=document.getElementById("transaction-rows");
const filter=document.getElementById("status-filter");
const refresh=document.getElementById("refresh");
const previous=document.getElementById("previous");
const next=document.getElementById("next");
const summary=document.getElementById("page-summary");
const signOut=document.getElementById("sign-out");
const PAGE_SIZE=25;
let client,config,offset=0,total=0;

function announce(message,kind="info"){alertBox.textContent=message;alertBox.dataset.kind=kind;}
function cell(value,cls=""){const el=document.createElement("td");if(cls)el.className=cls;el.textContent=value;return el;}
function money(minor,currency){const amount=Number(minor)/100;if(!Number.isFinite(amount))return "—";return new Intl.NumberFormat("en-NG",{style:"currency",currency:currency||"NGN",maximumFractionDigits:2}).format(amount);}
function statusName(value){return String(value||"").replaceAll("_"," ");}
async function load(){
 refresh.disabled=true;previous.disabled=true;next.disabled=true;
 try{
  const {data:sessionData}=await client.auth.getSession();const token=sessionData?.session?.access_token;
  if(!token)throw new Error("Your session has expired. Sign in again.");
  const url=new URL("/functions/v1/admin-vtu-reconciliation",config.supabaseUrl);
  url.searchParams.set("limit",String(PAGE_SIZE));url.searchParams.set("offset",String(offset));url.searchParams.set("status",filter.value);
  const response=await fetch(url.href,{headers:{Authorization:"Bearer "+token,Accept:"application/json"},cache:"no-store",credentials:"omit",redirect:"error"});
  let payload;try{payload=await response.json()}catch{throw new Error("The transaction service returned an unreadable response.");}
  if(!response.ok||payload?.success!==true){const error=new Error(payload?.message||"Transactions could not be loaded.");error.status=response.status;throw error;}
  const data=payload.data;total=Number(data.page?.total||0);rows.replaceChildren();
  if(!data.transactions?.length){const tr=document.createElement("tr");const td=cell("No transactions match this filter.","vtu-empty");td.colSpan=6;tr.append(td);rows.append(tr);}
  for(const tx of data.transactions||[]){
   const tr=document.createElement("tr");
   const ref=String(tx.reference||"");const short=ref.length>16?ref.slice(0,8)+"…"+ref.slice(-6):ref;
   const refCell=cell(short,"vtu-ref");refCell.title="Transaction reference";tr.append(refCell);
   tr.append(cell(String(tx.service||"").toUpperCase()),cell(String(tx.network||"").toUpperCase()),cell(money(tx.amount_minor,tx.currency)));
   const statusCell=cell(statusName(tx.status));const pill=document.createElement("span");pill.className="vtu-status";pill.dataset.status=String(tx.status||"");pill.textContent=statusName(tx.status);statusCell.replaceChildren(pill);tr.append(statusCell);
   const date=tx.updated_at?new Date(tx.updated_at):null;tr.append(cell(date&&!Number.isNaN(date.valueOf())?date.toLocaleString():"—"));rows.append(tr);
  }
  summary.textContent=total?"Showing "+(offset+1)+"–"+(offset+(data.transactions||[]).length)+" of "+total:"No records";
  previous.disabled=offset===0;next.disabled=!data.page?.has_more;
  panel.hidden=false;announce("Transaction records loaded.");
 }catch(error){announce(error.message||"The reconciliation workspace could not be loaded.","error");if(error.status===401||error.status===403)panel.hidden=true;}
 finally{refresh.disabled=false;}
}
async function start(){
 try{config=getRuntimeConfig();client=getSupabaseClient();const {data,error}=await client.auth.getUser();if(error||!data?.user){identity.textContent="Not signed in";announce("Sign in with the platform administrator account to continue.","error");return;}identity.textContent=data.user.email||"Platform administrator";signOut.hidden=false;await load();}
 catch(error){announce(error.message||"The reconciliation workspace could not start.","error");}
}
filter.addEventListener("change",()=>{offset=0;load()});
refresh.addEventListener("click",()=>load());
previous.addEventListener("click",()=>{offset=Math.max(0,offset-PAGE_SIZE);load()});
next.addEventListener("click",()=>{offset+=PAGE_SIZE;load()});
signOut.addEventListener("click",async()=>{signOut.disabled=true;try{await client.auth.signOut();globalThis.location.assign("/auth/login.html");}catch{announce("Sign out could not be confirmed.","error");signOut.disabled=false;}});
start();
