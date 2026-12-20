import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";

const alertBox=document.getElementById("support-alert");
const identity=document.getElementById("staff-identity");
const queuePanel=document.getElementById("queue-panel");
const list=document.getElementById("case-list");
const detail=document.getElementById("case-detail");
const count=document.getElementById("case-count");
const filter=document.getElementById("status-filter");
const refresh=document.getElementById("refresh-queue");
const signOut=document.getElementById("sign-out");
let client,config,tickets=[],selectedId=null,canManage=false;
const statusLabel=value=>String(value||"").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());
function announce(message,kind="info"){alertBox.textContent=message;alertBox.dataset.kind=kind;}
function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;}
async function api(){
 const {data}=await client.auth.getSession();const token=data?.session?.access_token;
 if(!token)throw new Error("Your session has expired. Sign in again.");
 const url=new URL("/functions/v1/admin-support-queue",config.supabaseUrl);
 url.searchParams.set("limit","75");url.searchParams.set("status",filter.value);
 const response=await fetch(url.href,{headers:{Authorization:"Bearer "+token,Accept:"application/json"},cache:"no-store",credentials:"omit",redirect:"error"});
 let payload;try{payload=await response.json()}catch{throw new Error("The support service returned an unreadable response.");}
 if(!response.ok||payload?.success!==true){const e=new Error(payload?.message||"Support queue unavailable.");e.status=response.status;throw e;}
 return payload.data;
}
function renderList(){
 list.replaceChildren();count.textContent=String(tickets.length);
 if(!tickets.length){list.append(node("p","support-empty-state","No cases are available in this queue for the selected status."));detail.replaceChildren(node("div","support-empty","No case selected"));return;}
 tickets.forEach(ticket=>{
  const button=node("button","support-case");button.type="button";button.setAttribute("aria-pressed",String(ticket.id===selectedId));
  const top=node("div","support-case__top");top.append(node("strong","",ticket.ticket_reference),node("span","support-pill",statusLabel(ticket.ticket_status)));
  const subject=node("span","support-case__subject",ticket.subject);
  const bottom=node("div","support-case__top");bottom.append(node("small","",ticket.ticket_category.replaceAll("_"," ")),node("small","",new Date(ticket.created_at).toLocaleString()));
  button.append(top,subject,bottom);button.addEventListener("click",()=>{selectedId=ticket.id;renderList();renderDetail(ticket);});list.append(button);
 });
 const selected=tickets.find(t=>t.id===selectedId)||tickets[0];selectedId=selected.id;renderListSelectionOnly();renderDetail(selected);
}
function renderListSelectionOnly(){for(const button of list.querySelectorAll(".support-case")){const ref=button.querySelector("strong")?.textContent;button.setAttribute("aria-pressed",String(tickets.find(t=>t.ticket_reference===ref)?.id===selectedId));}}
function renderDetail(ticket){
 detail.replaceChildren();const wrap=node("div","support-detail");
 wrap.append(node("p","admin-eyebrow","CASE "+ticket.ticket_reference),node("h3","",ticket.subject));
 const meta=node("div","support-detail__meta");
 [statusLabel(ticket.ticket_status),statusLabel(ticket.priority)+" priority",statusLabel(ticket.ticket_category),new Date(ticket.created_at).toLocaleString()].forEach(v=>meta.append(node("span","",v)));
 wrap.append(meta);
 if(ticket.customer_name)wrap.append(node("p","support-subtitle","Customer: "+ticket.customer_name));
 const thread=node("div","support-thread");
 (ticket.messages||[]).forEach(message=>{
  const item=node("article","support-message");item.dataset.internal=String(message.is_internal_note===true);
  const head=node("div","support-message__head");head.append(node("span","",message.is_internal_note?"INTERNAL NOTE":statusLabel(message.sender_type)),node("time","",new Date(message.created_at).toLocaleString()));
  item.append(head,node("p","",message.message_body||""));thread.append(item);
 });
 if(!ticket.messages?.length)thread.append(node("p","support-empty-state","No conversation messages are available."));
 wrap.append(thread);
 const note=node("p","admin-footnote",canManage?"You have support-management permission. Write and assignment actions will be enabled only after their audited server workflows are released.":"Read-only access. Contact a support supervisor if this case needs reassignment or escalation.");
 wrap.append(note);detail.append(wrap);
}
async function load(){refresh.disabled=true;try{const data=await api();tickets=data.tickets||[];canManage=data.permissions?.can_manage===true;selectedId=null;renderList();queuePanel.hidden=false;announce("Authorised support queue loaded. Internal notes are visible only in this staff workspace.");}catch(e){announce(e.message,"error");if(e.status===401||e.status===403){queuePanel.hidden=true;}}finally{refresh.disabled=false;}}
async function start(){
 try{config=getRuntimeConfig();client=getSupabaseClient();const {data,error}=await client.auth.getUser();if(error||!data?.user){identity.textContent="Not signed in";announce("Sign in with an authorised Rewario support account to continue.","error");return;}identity.textContent=data.user.email||"Authenticated staff member";signOut.hidden=false;await load();}
 catch(e){announce(e.message||"The support workspace could not start.","error");}
}
filter.addEventListener("change",()=>load());refresh.addEventListener("click",()=>load());
signOut.addEventListener("click",async()=>{signOut.disabled=true;try{await client.auth.signOut();globalThis.location.assign("/auth/login.html");}catch{announce("Sign out could not be confirmed.","error");signOut.disabled=false;}});
start();
