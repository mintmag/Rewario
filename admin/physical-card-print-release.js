import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";

const form=document.querySelector("#pc-print-release-form");
const artifactInput=document.querySelector("#pc-artifact-id");
const submit=document.querySelector("#pc-print-release-submit");
const status=document.querySelector("#pc-print-release-status");
const download=document.querySelector("#pc-print-release-download");
let busy=false;

function announce(message,error=false){
  status.textContent=message;
  status.dataset.kind=error?"error":"info";
  status.hidden=false;
}
async function invoke(name,token,artifactId){
  const config=getRuntimeConfig();
  const response=await fetch(config.supabaseUrl.replace(/\/$/,"")+"/functions/v1/"+name,{
    method:"POST",
    headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},
    body:JSON.stringify({artifact_id:artifactId}),
    cache:"no-store",credentials:"omit",redirect:"error"
  });
  const payload=await response.json().catch(()=>null);
  if(!response.ok||payload?.success!==true){
    throw new Error(payload?.message||"The secure print release step failed ("+response.status+").");
  }
  return payload.data;
}
form.addEventListener("submit",async event=>{
  event.preventDefault();
  if(busy)return;
  const artifactId=artifactInput.value.trim();
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(artifactId)){
    announce("Enter a valid production artifact UUID.",true);return;
  }
  busy=true;submit.disabled=true;download.hidden=true;download.removeAttribute("href");
  try{
    const supabase=getSupabaseClient();
    const {data,error}=await supabase.auth.getSession();
    const token=data?.session?.access_token;
    if(error||!token)throw new Error("Your secure admin session has expired. Sign in again.");
    announce("Step 1 of 3: checking the stored PDF bytes…");
    const integrity=await invoke("verify-physical-card-production-artifact-integrity",token,artifactId);
    if(integrity?.integrity_status!=="verified"||integrity?.digest_match!==true)throw new Error("The PDF did not pass byte-integrity verification. Printing is blocked.");
    announce("Step 2 of 3: checking payment, approvals, stock and production specification…");
    const gate=await invoke("run-physical-card-preprint-gate",token,artifactId);
    if(gate?.gate_result!=="passed"||gate?.dispatch_authorized!==false)throw new Error("The final pre-print gate did not return a valid pass.");
    announce("Step 3 of 3: requesting a staff-audited, short-lived print link…");
    const release=await invoke("release-physical-card-print-file",token,artifactId);
    if(typeof release?.download_url!=="string"||release?.expires_in_seconds!==60)throw new Error("The server did not return a valid short-lived print link.");
    download.href=release.download_url;
    download.hidden=false;
    announce("Authorised PDF is ready. The private link expires in 60 seconds. Download it now and print only for the approved Rewario order.");
  }catch(error){
    announce(error instanceof Error?error.message:"Print release could not be completed.",true);
  }finally{busy=false;submit.disabled=false;}
});
