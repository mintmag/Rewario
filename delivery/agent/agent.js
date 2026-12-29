import { getSupabaseClient } from "/js/supabase.js";
import { getVerifiedUser, signOut } from "/js/auth.js";
import { watchForSignOut } from "/js/session-guard.js";
import { getRuntimeConfig } from "/js/config.js";
import { getPublicErrorMessage } from "/js/error-handler.js";

const $ = (selector) => document.querySelector(selector);
const alertBox = $("#agent-alert"), jobsRoot = $("#agent-jobs");
const refreshButton = $("#agent-refresh"), signOutButton = $("#agent-sign-out");
let busy = false, stopWatching;
function announce(message, kind = "info") {
  alertBox.textContent = message; alertBox.dataset.kind = kind; alertBox.hidden = !message;
}
function el(tag, className, value) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (value !== undefined && value !== null) item.textContent = String(value);
  return item;
}
function localDate(value) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-NG", {dateStyle:"medium",timeStyle:"short",timeZone:"Africa/Lagos"}).format(date)
    : "Not recorded";
}
async function verifyRecipientOtp(jobId,otp) {
  const {data,error} = await getSupabaseClient().auth.getSession();
  const token = data?.session?.access_token;
  if (error || !token) throw new Error("Your secure session has expired. Sign in again.");
  const config = getRuntimeConfig();
  const response = await fetch(config.supabaseUrl.replace(/\/$/,"") + "/functions/v1/verify-surprise-delivery-otp",{
    method:"POST",
    headers:{Authorization:"Bearer "+token,Accept:"application/json","Content-Type":"application/json"},
    body:JSON.stringify({job_id:jobId,otp}),
    cache:"no-store",credentials:"omit",redirect:"error"
  });
  const payload=await response.json();
  if(!response.ok||payload?.success!==true) throw new Error(payload?.message||"Recipient verification failed.");
  return payload.data;
}
async function request(path, method = "GET", body) {
  const {data,error} = await getSupabaseClient().auth.getSession();
  const token = data?.session?.access_token;
  if (error || !token) throw new Error("Your secure session has expired. Sign in again.");
  const config = getRuntimeConfig();
  const response = await fetch(config.supabaseUrl.replace(/\/$/,"") + "/functions/v1/delivery-agent-portal" + path,{
    method, headers:{Authorization:"Bearer "+token,Accept:"application/json",...(body?{"Content-Type":"application/json"}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"
  });
  const payload = await response.json();
  if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "The delivery request could not be completed.");
  return payload.data;
}
function actionButton(label, action, jobId, disabled = false) {
  const button = el("button","admin-button admin-button--secondary",label);
  button.type = "button"; button.disabled = disabled;
  button.addEventListener("click", async () => {
    if (busy) return;
    let otp;
    if (action === "confirm_delivery") {
      otp = globalThis.prompt("Enter the recipient's OTP only after the gift has been physically handed to them.");
      if (!otp) return;
      if (!/^\d{6}$/.test(otp.trim())) { announce("Enter the six-digit recipient OTP.", "error"); return; }
    }
    button.disabled = true;
    try {
      const result = action === "confirm_delivery" ? await verifyRecipientOtp(jobId,otp.trim()) : await request("", "POST", {job_id:jobId,action});
      announce(result.message || "Delivery job updated.");
      await load();
    } catch(error) {
      announce(getPublicErrorMessage(error,"The delivery job could not be updated."),"error");
      button.disabled = false;
    }
  });
  return button;
}
function render(rows) {
  jobsRoot.replaceChildren();
  $("#agent-total").textContent = String(rows.length);
  $("#agent-custody").textContent = String(rows.filter(x=>["picked_up","in_transit","out_for_delivery"].includes(x.job_status)).length);
  $("#agent-out").textContent = String(rows.filter(x=>x.job_status==="out_for_delivery").length);
  if (!rows.length) { jobsRoot.append(el("p","agent-empty","You have no delivery assignments at the moment.")); return; }
  for (const job of rows) {
    const card=el("article","agent-job"), head=el("div","agent-job__head");
    const title=el("div");
    title.append(el("h3", "", job.job_reference),el("p","agent-job__ref",job.parcel_reference || "Parcel reference unavailable"));
    head.append(title,el("span","agent-job__status",job.job_status.replaceAll("_"," ")));
    card.append(head);
    const meta=el("div","agent-job__meta");
    for(const [label,value] of [["Order reference",job.order_reference],["Recipient",job.recipient_display_name || "Shown after assignment"],["Delivery area",job.delivery_area || "See dispatch instructions"],["Assigned",localDate(job.assigned_at)],["Accepted",localDate(job.accepted_at)],["Custody received",localDate(job.custody_received_at)]]) {
      const cell=el("div"); cell.append(el("span","",label),el("strong","",value)); meta.append(cell);
    }
    card.append(meta);
    const actions=el("div","agent-job__actions");
    if(job.job_status==="assigned") actions.append(actionButton("Accept assignment","accept",job.id));
    if(job.job_status==="accepted") actions.append(actionButton("Confirm parcel collected","pickup",job.id));
    if(job.job_status==="picked_up") actions.append(actionButton("Start transit","in_transit",job.id));
    if(job.job_status==="in_transit") actions.append(actionButton("Out for delivery","out_for_delivery",job.id));
    if(job.job_status==="out_for_delivery") {
      actions.append(actionButton("Send / resend recipient code","resend_otp",job.id));
      actions.append(actionButton("Verify recipient handover","confirm_delivery",job.id));
    }
    if(!actions.childElementCount) actions.append(el("span","agent-job__note","No action is available for this delivery status."));
    card.append(actions);
    card.append(el("p","agent-job__note",job.job_status==="out_for_delivery"?"Send or resend the code when delivery is approaching handover. Enter it only after the gift is physically handed to the rightful recipient. Never ask them to share it in advance.":"Recipient OTP is never displayed here. The code is issued when the delivery is out for delivery, not at parcel pickup."));
    jobsRoot.append(card);
  }
}
async function load() {
  if(busy)return; busy=true; refreshButton.disabled=true; announce("Loading your assigned deliveries…");
  try { const data=await request(""); if(!Array.isArray(data.jobs)) throw new Error("The delivery service returned an invalid response."); render(data.jobs); announce("Your delivery queue is up to date."); }
  catch(error){ announce(getPublicErrorMessage(error,"Your delivery queue is unavailable."),"error"); jobsRoot.replaceChildren(el("p","agent-empty","Could not load assigned deliveries. Check your access and refresh.")); }
  finally { busy=false; refreshButton.disabled=false; }
}
try {
  const user=await getVerifiedUser();
  if(!user) globalThis.location.replace("/auth/login.html");
  else {
    $("#agent-identity").textContent=user.email || "Approved delivery agent";
    stopWatching=watchForSignOut(getSupabaseClient(),()=>{stopWatching?.();globalThis.location.replace("/auth/login.html");});
    await load();
  }
} catch(error) { announce(getPublicErrorMessage(error,"Sign in with your approved Rewario delivery-agent account."),"error"); }
refreshButton.addEventListener("click",()=>void load());
signOutButton.addEventListener("click",async()=>{signOutButton.disabled=true;try{const {error}=await signOut();if(error)throw error;globalThis.location.replace("/auth/login.html");}catch{announce("You could not be signed out. Try again.","error");signOutButton.disabled=false;}});
