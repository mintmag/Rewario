import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

const $ = (s) => document.querySelector(s);
const statusBox = $("#admin-status"), identity = $("#admin-identity"), signOutButton = $("#admin-sign-out");
const rows = $("#sq-rows"), countLabel = $("#sq-count"), pageLabel = $("#sq-page");
const prev = $("#sq-prev"), next = $("#sq-next"), refresh = $("#sq-refresh");
const statusFilter = $("#sq-status"), paymentFilter = $("#sq-payment");
const proofPanel = $("#sq-proof-preview-panel"), proofFrame = $("#sq-proof-preview-frame"), proofPreviewStatus = $("#sq-proof-preview-status"), proofClose = $("#sq-proof-preview-close");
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
    if(!orders.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=7;td.textContent="No orders match these filters.";tr.append(td);rows.append(tr);}
    for(const order of orders){
      const tr=document.createElement("tr");
      const values=[order.order_reference,order.order_type,order.order_status,order.payment_status,money(order.total_amount_minor,order.currency_code),dateLabel(order.created_at)];
      values.forEach((value,index)=>{const td=document.createElement("td");if(index===2||index===3){const pill=document.createElement("span");pill.className="sq-pill";pill.textContent=String(value??"unknown");td.append(pill);}else td.textContent=String(value??"—");tr.append(td);});
      const productionCell=document.createElement("td");
      const job=order.print_job;
      if(!job){
        productionCell.textContent=order.includes_physical_card&&order.payment_status==="paid"?"Waiting for print job":"—";
      }else{
        const state=document.createElement("span");state.className="sq-pill";state.textContent=String(job.approval_status||job.job_status||"pending");productionCell.append(state);
        if(job.latest_revision){
          const viewButton=document.createElement("button");viewButton.type="button";viewButton.className="sq-action";viewButton.textContent="View proof";
          viewButton.addEventListener("click",()=>void openProof(job.id));productionCell.append(viewButton);
          if(job.latest_revision.sender_review_status==="approved"&&job.approval_status!=="approved"){
            const approveButton=document.createElement("button");approveButton.type="button";approveButton.className="sq-action";approveButton.textContent="Approve production";
            approveButton.addEventListener("click",()=>void approveProof(job.id,job.latest_revision,approveButton));productionCell.append(approveButton);
          }else if(job.latest_revision.sender_review_status==="revision_requested"){
            const reviseButton=document.createElement("button");reviseButton.type="button";reviseButton.className="sq-action";reviseButton.textContent="Generate revised proof";
            reviseButton.addEventListener("click",()=>void generateProof(job.id,reviseButton));productionCell.append(reviseButton);
          }else if(job.latest_revision.sender_review_status!=="approved"){
            const waiting=document.createElement("small");waiting.textContent="Awaiting sender approval";productionCell.append(waiting);
          }
        }else if(order.payment_status==="paid"&&order.includes_physical_card){
          const generateButton=document.createElement("button");generateButton.type="button";generateButton.className="sq-action";generateButton.textContent="Generate proof";
          generateButton.addEventListener("click",()=>void generateProof(job.id,generateButton));productionCell.append(generateButton);
        }
      }
      tr.append(productionCell);
      rows.append(tr);
    }
    total=page.total;countLabel.textContent=total.toLocaleString("en-NG")+" matching orders";
    pageLabel.textContent="Showing "+(total?offset+1:0)+"–"+(offset+orders.length)+" of "+total;
    prev.disabled=offset===0;next.disabled=!page.has_more;announce("Rewario Surprises queue refreshed.");
  } catch(error){announce(error instanceof Error?error.message:"Orders could not be loaded.",true);if(error?.status===401||error?.status===403)rows.replaceChildren();}
  finally{busy=false;refresh.disabled=false;}
}
async function invokeAdminFunction(name, body) {
  const {data,error}=await supabase.auth.getSession();
  const token=data?.session?.access_token;
  if(error||!token)throw new Error("Your secure admin session has expired. Sign in again.");
  const config=getRuntimeConfig();
  const response=await fetch(config.supabaseUrl.replace(/\/$/,"")+"/functions/v1/"+name,{
    method:"POST",
    headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},
    body:JSON.stringify(body),cache:"no-store",credentials:"omit",redirect:"error"
  });
  const payload=await response.json().catch(()=>null);
  if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"The physical-card production action failed ("+response.status+").");
  return payload.data;
}
async function openProof(printJobId) {
  if(!proofPanel||!proofFrame)throw new Error("The proof preview panel is unavailable.");
  proofPreviewStatus.textContent="Opening the latest private proof…";
  const result=await invokeAdminFunction("admin-physical-card-proof-view",{print_job_id:printJobId});
  if(typeof result?.proof_url!=="string"||!result.proof_url.startsWith("https://")||result.expires_in_seconds!==180)throw new Error("The server did not return a valid short-lived proof preview.");
  proofFrame.src=result.proof_url;
  proofPanel.hidden=false;
  proofPreviewStatus.textContent="Revision "+result.revision_number+" · Sender review: "+result.sender_review_status+". This private preview link expires in 180 seconds.";
  proofPanel.scrollIntoView({behavior:"smooth",block:"start"});
}
async function generateProof(printJobId,button) {
  if(!globalThis.confirm("Generate a private proof from the paid order's saved artwork, recipient portrait, dedication and message? No print job will be dispatched."))return;
  button.disabled=true;
  try{
    announce("Generating the two-spread physical card proof…");
    await invokeAdminFunction("generate-physical-card-proof",{print_job_id:printJobId});
    await openProof(printJobId);
    await load();
    announce("The private proof has been generated. It is awaiting sender review and separate internal production approval.");
  }catch(error){announce(error instanceof Error?error.message:"The proof could not be generated.",true);}
  finally{button.disabled=false;}
}
async function approveProof(printJobId,revision,button) {
  if(!globalThis.confirm("Approve this exact sender-approved proof for production review? This does not create a PDF or dispatch a printer."))return;
  button.disabled=true;
  try{
    announce("Recording independent production approval…");
    await invokeAdminFunction("approve-physical-card-production",{
      print_job_id:printJobId,revision_number:revision.revision_number,
      content_hash:revision.content_hash,decision:"approve"
    });
    await load();
    announce("Internal production approval recorded. PDF conversion and final print release remain separate gates.");
  }catch(error){announce(error instanceof Error?error.message:"Production approval could not be recorded.",true);}
  finally{button.disabled=false;}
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
proofClose?.addEventListener("click",()=>{if(proofFrame)proofFrame.removeAttribute("src");if(proofPanel)proofPanel.hidden=true;});
start();
