import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

const $ = (s) => document.querySelector(s);
const statusBox = $("#admin-status"), identity = $("#admin-identity"), signOutButton = $("#admin-sign-out");
const rows = $("#sq-rows"), countLabel = $("#sq-count"), pageLabel = $("#sq-page");
const prev = $("#sq-prev"), next = $("#sq-next"), refresh = $("#sq-refresh");
const statusFilter = $("#sq-status"), paymentFilter = $("#sq-payment");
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
    if(!orders.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=6;td.textContent="No orders match these filters.";tr.append(td);rows.append(tr);}
    for(const order of orders){
      const tr=document.createElement("tr");
      const values=[order.order_reference,order.order_type,order.order_status,order.payment_status,money(order.total_amount_minor,order.currency_code),dateLabel(order.created_at)];
      values.forEach((value,index)=>{const td=document.createElement("td");if(index===2||index===3){const pill=document.createElement("span");pill.className="sq-pill";pill.textContent=String(value??"unknown");td.append(pill);}else td.textContent=String(value??"—");tr.append(td);});
      rows.append(tr);
    }
    total=page.total;countLabel.textContent=total.toLocaleString("en-NG")+" matching orders";
    pageLabel.textContent="Showing "+(total?offset+1:0)+"–"+(offset+orders.length)+" of "+total;
    prev.disabled=offset===0;next.disabled=!page.has_more;announce("Rewario Surprises queue refreshed.");
  } catch(error){announce(error instanceof Error?error.message:"Orders could not be loaded.",true);if(error?.status===401||error?.status===403)rows.replaceChildren();}
  finally{busy=false;refresh.disabled=false;}
}
async function start(){
  try{supabase=getSupabaseClient();const {data,error}=await supabase.auth.getUser();if(error||!data?.user){identity.textContent="Not signed in";announce("Sign in with an authorised administrator account.",true);return;}identity.textContent=data.user.email||"Authenticated administrator";signOutButton.hidden=false;await load();}
  catch(error){announce(error instanceof Error?error.message:"Administration could not start.",true);}
}
refresh.addEventListener("click",()=>load());
statusFilter.addEventListener("change",()=>{offset=0;load();});
paymentFilter.addEventListener("change",()=>{offset=0;load();});
prev.addEventListener("click",()=>{offset=Math.max(0,offset-PAGE_SIZE);load();});
next.addEventListener("click",()=>{if(offset+PAGE_SIZE<total){offset+=PAGE_SIZE;load();}});
signOutButton.addEventListener("click",async()=>{signOutButton.disabled=true;try{await signOut();globalThis.location.assign("/auth/login.html");}catch{announce("Sign out could not be confirmed. Close this tab after ending your session.",true);signOutButton.disabled=false;}});
start();
