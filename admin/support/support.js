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
let client,config,tickets=[],selectedId=null,canManage=false,assignableTeams=[];
const actionKeys=new Map();
const statusLabel=value=>String(value||"").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());
function announce(message,kind="info"){alertBox.textContent=message;alertBox.dataset.kind=kind;}
function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;}
function option(value,label,selected){const item=node("option","",label);item.value=value;item.selected=selected;return item;}
async function token(){const {data}=await client.auth.getSession();if(!data?.session?.access_token)throw new Error("Your session has expired. Sign in again.");return data.session.access_token;}
async function api(){
 const accessToken=await token();const url=new URL("/functions/v1/admin-support-queue",config.supabaseUrl);
 url.searchParams.set("limit","75");url.searchParams.set("status",filter.value);
 const response=await fetch(url.href,{headers:{Authorization:"Bearer "+accessToken,Accept:"application/json"},cache:"no-store",credentials:"omit",redirect:"error"});
 let payload;try{payload=await response.json()}catch{throw new Error("The support service returned an unreadable response.");}
 if(!response.ok||payload?.success!==true){const e=new Error(payload?.message||"Support queue unavailable.");e.status=response.status;throw e;}
 return payload.data;
}
async function performAction(ticket,actionType,values){
 const keyName=ticket.id+":"+actionType;
 const fingerprint=JSON.stringify({expectedUpdatedAt:ticket.updated_at,actionType,...values});
 const previous=actionKeys.get(keyName);
 const idempotencyKey=previous?.fingerprint===fingerprint?previous.idempotencyKey:crypto.randomUUID();
 actionKeys.set(keyName,{idempotencyKey,fingerprint});
 const response=await fetch(new URL("/functions/v1/admin-support-actions",config.supabaseUrl).href,{
  method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
  body:JSON.stringify({ticketId:ticket.id,expectedUpdatedAt:ticket.updated_at,idempotencyKey,actionType,...values}),
  cache:"no-store",credentials:"omit",redirect:"error"
 });
 let payload;try{payload=await response.json()}catch{throw new Error("The support service returned an unreadable response.");}
 if(!response.ok||payload?.success!==true){
  if(response.status===409||response.status===403||response.status===400)actionKeys.delete(keyName);
  const error=new Error(payload?.message||"The support action could not be completed.");error.status=response.status;throw error;
 }
 actionKeys.delete(keyName);
 announce(payload.message||"Support case updated.","success");
 await load(ticket.id);
}
function renderList(){
 list.replaceChildren();count.textContent=String(tickets.length);
 if(!tickets.length){list.append(node("p","support-empty-state","No cases are available in this queue for the selected status."));detail.replaceChildren(node("div","support-empty","No case selected"));return;}
 if(!tickets.some(t=>t.id===selectedId))selectedId=tickets[0].id;
 for(const ticket of tickets){
  const button=node("button","support-case");button.type="button";button.setAttribute("aria-pressed",String(ticket.id===selectedId));
  const top=node("div","support-case__top");top.append(node("strong","",ticket.ticket_reference),node("span","support-pill",statusLabel(ticket.ticket_status)));
  const subject=node("span","support-case__subject",ticket.subject);
  const bottom=node("div","support-case__top");bottom.append(node("small","",ticket.ticket_category.replaceAll("_"," ")),node("small","",new Date(ticket.created_at).toLocaleString()));
  button.append(top,subject,bottom);button.addEventListener("click",()=>{selectedId=ticket.id;renderList();});list.append(button);
 }
 const selected=tickets.find(t=>t.id===selectedId);if(selected)renderDetail(selected);
}
function addMessageForm(wrap,ticket,actionType,label,placeholder){
 const form=node("form","support-action-form "+(actionType==="internal_note"?"support-action-form--internal":""));
 const heading=node("h4","",label),area=node("textarea","");area.rows=4;area.maxLength=4000;area.required=true;area.placeholder=placeholder;
 const button=node("button","admin-button admin-button--primary",actionType==="public_reply"?"Send reply":"Add internal note");button.type="submit";
 form.append(heading,area,button);
 form.addEventListener("submit",async event=>{event.preventDefault();const message=area.value.trim();if(message.length<2){announce("Enter a message before submitting.","error");return;}button.disabled=true;try{await performAction(ticket,actionType,{message});}catch(e){announce(e.message,"error");button.disabled=false;}});
 wrap.append(form);
}
function addSelectAction(wrap,ticket,actionType,label,values,current){
 const form=node("form","support-setting-form");
 const field=node("label","",label);const select=node("select","");select.id="support-"+actionType+"-"+ticket.id;field.htmlFor=select.id;select.required=true;
 for(const value of values)select.append(option(value,statusLabel(value),value===current));
 const button=node("button","admin-button admin-button--secondary","Save");button.type="submit";
 form.append(field,select,button);
 form.addEventListener("submit",async event=>{event.preventDefault();if(select.value===current)return;button.disabled=true;try{await performAction(ticket,actionType,{[actionType]:select.value});}catch(e){announce(e.message,"error");button.disabled=false;}});
 wrap.append(form);
}
async function assignTeam(ticket,teamId,note,button){
 const key=crypto.randomUUID();button.disabled=true;
 try{
  const response=await fetch(new URL("/functions/v1/admin-support-assignment",config.supabaseUrl).href,{
   method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
   body:JSON.stringify({ticketId:ticket.id,teamId,assignedUserId:null,expectedUpdatedAt:ticket.updated_at,idempotencyKey:key,note:note||null}),
   cache:"no-store",credentials:"omit",redirect:"error"
  });
  let payload;try{payload=await response.json()}catch{throw new Error("The support service returned an unreadable response.");}
  if(!response.ok||payload?.success!==true){const error=new Error(payload?.message||"The case could not be assigned.");error.status=response.status;throw error;}
  announce(payload.message||"Support case assigned.","success");await load(ticket.id);
 }catch(error){announce(error.message,"error");button.disabled=false;}
}
function addAssignmentForm(wrap,ticket){
 if(!assignableTeams.length||ticket.ticket_status==="cancelled"||ticket.ticket_status==="closed")return;
 const form=node("form","support-setting-form support-assignment-form");
 const label=node("label","","Assign to team");const select=node("select","");
 select.id="support-team-"+ticket.id;select.required=true;label.htmlFor=select.id;
 select.append(option("","Choose a support team",false));
 for(const team of assignableTeams)select.append(option(team.id,team.team_name+" · "+statusLabel(team.team_type),team.id===ticket.assigned_team_id));
 const note=node("input","");note.type="text";note.maxLength=500;note.placeholder="Optional handover note";
 const button=node("button","admin-button admin-button--primary","Assign team");button.type="submit";
 form.append(label,select,note,button);
 form.addEventListener("submit",event=>{event.preventDefault();if(!select.value){announce("Choose a support team.","error");return;}if(select.value===ticket.assigned_team_id){announce("This case is already assigned to that team.");return;}void assignTeam(ticket,select.value,note.value.trim(),button);});
 wrap.append(form);
}
async function escalateCase(ticket,reason,button){
 const idempotencyKey=crypto.randomUUID();button.disabled=true;
 try{
  const response=await fetch(new URL("/functions/v1/admin-support-escalation",config.supabaseUrl).href,{
   method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
   body:JSON.stringify({ticketId:ticket.id,expectedUpdatedAt:ticket.updated_at,idempotencyKey,reason}),
   cache:"no-store",credentials:"omit",redirect:"error"
  });
  let payload;try{payload=await response.json()}catch{throw new Error("The support service returned an unreadable response.");}
  if(!response.ok||payload?.success!==true){const error=new Error(payload?.message||"The case could not be escalated.");error.status=response.status;throw error;}
  announce(payload.message||"Support case escalated.","success");await load(ticket.id);
 }catch(error){announce(error.message,"error");button.disabled=false;}
}
function addEscalationForm(wrap,ticket){
 if(ticket.ticket_status==="resolved"||ticket.ticket_status==="closed"||ticket.ticket_status==="cancelled")return;
 const form=node("form","support-action-form support-escalation-form");
 form.append(node("h4","","Escalate case"));
 const area=node("textarea","");area.rows=3;area.maxLength=1000;area.minLength=5;area.required=true;
 area.placeholder="Explain why this case needs escalation and what assistance is required.";
 const button=node("button","admin-button admin-button--secondary","Check and escalate");button.type="submit";
 form.append(area,button);
 form.addEventListener("submit",event=>{event.preventDefault();const reason=area.value.trim();if(reason.length<5){announce("Add a clear escalation reason.","error");return;}void escalateCase(ticket,reason,button);});
 wrap.append(form);
}
function formatSlaDate(value){
 if(!value||value==="infinity")return "Not available";
 const date=new Date(value);return Number.isNaN(date.getTime())?"Not available":date.toLocaleString();
}
function renderSlaSummary(wrap,ticket){
 if(!ticket.sla)return;
 const sla=ticket.sla,pauses=Array.isArray(ticket.slaPauses)?ticket.slaPauses:[];
 const section=node("section","support-sla-summary");
 section.append(node("h4","","Service response targets"));
 section.append(node("p","support-subtitle","Clock: "+(sla.sla_clock_mode==="business_minutes"?"Regional business minutes":"Calendar minutes (24/7)")));
 const responseState=sla.first_response_met_at?"Met "+formatSlaDate(sla.first_response_met_at):sla.first_response_breached_at?"Breached "+formatSlaDate(sla.first_response_breached_at):"Due "+formatSlaDate(sla.first_response_due_at);
 section.append(node("p","","First response: "+responseState));
 const activePause=pauses.find(p=>!p.resumed_at);
 let resolutionState;
 if(sla.resolution_met_at)resolutionState="Met "+formatSlaDate(sla.resolution_met_at);
 else if(sla.resolution_breached_at)resolutionState="Breached "+formatSlaDate(sla.resolution_breached_at);
 else if(activePause)resolutionState="Paused — awaiting customer since "+formatSlaDate(activePause.started_at);
 else resolutionState="Due "+formatSlaDate(sla.resolution_due_at);
 section.append(node("p","","Resolution: "+resolutionState));
 if(pauses.length){
  const history=node("div","support-sla-summary__history");
  history.append(node("strong","","Pause history"));
  pauses.slice(0,5).forEach(p=>{
   const duration=p.resumed_at?(Number(p.paused_seconds||0)/60).toFixed(1)+" minutes":"currently paused";
   history.append(node("p","",formatSlaDate(p.started_at)+" · "+(p.resumed_at?"resumed "+formatSlaDate(p.resumed_at):"awaiting customer")+" · "+duration));
  });
  section.append(history);
 }
 wrap.append(section);
}
function renderDetail(ticket){
 detail.replaceChildren();const wrap=node("div","support-detail");
 wrap.append(node("p","admin-eyebrow","CASE "+ticket.ticket_reference),node("h3","",ticket.subject));
 const meta=node("div","support-detail__meta");
 [statusLabel(ticket.ticket_status),statusLabel(ticket.priority)+" priority",statusLabel(ticket.ticket_category),new Date(ticket.created_at).toLocaleString()].forEach(v=>meta.append(node("span","",v)));
 wrap.append(meta);
 renderSlaSummary(wrap,ticket);
 if(ticket.customer_name)wrap.append(node("p","support-subtitle","Customer: "+ticket.customer_name));
 const thread=node("div","support-thread");
 (ticket.messages||[]).forEach(message=>{
  const item=node("article","support-message");item.dataset.internal=String(message.is_internal_note===true);
  const head=node("div","support-message__head");head.append(node("span","",message.is_internal_note?"INTERNAL NOTE":statusLabel(message.sender_type)),node("time","",new Date(message.created_at).toLocaleString()));
  item.append(head,node("p","",message.message_body||""));thread.append(item);
 });
 if(!ticket.messages?.length)thread.append(node("p","support-empty-state","No conversation messages are available."));
 wrap.append(thread);
 const intelligence=node("section","support-intelligence");
 intelligence.append(node("h4","","Rewario Intelligence assistance"));
 intelligence.append(node("p","support-subtitle","Prepare a case summary, routing suggestion and editable reply draft. Nothing is sent or changed automatically."));
 const assistButton=node("button","admin-button admin-button--secondary","Prepare case assistance");assistButton.type="button";
 const assistStatus=node("p","support-subtitle","Assistance is available only for cases in your authorised queue.");
 intelligence.append(assistButton,assistStatus);
 assistButton.addEventListener("click",async()=>{
  assistButton.disabled=true;assistStatus.textContent="Reviewing the authorised case…";
  const previous=intelligence.querySelector(".support-intelligence__result");if(previous)previous.remove();
  try{
   const response=await fetch(new URL("/functions/v1/support-intelligence",config.supabaseUrl).href,{
    method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
    body:JSON.stringify({ticketId:ticket.id}),cache:"no-store",credentials:"omit",redirect:"error"
   });
   let payload;try{payload=await response.json()}catch{throw new Error("The support assistance service returned an unreadable response.");}
   if(!response.ok||payload?.success!==true){const error=new Error(payload?.message||"Support assistance is unavailable.");error.status=response.status;throw error;}
   const data=payload.data||{},result=node("div","support-intelligence__result");
   result.append(node("h5","","Case summary"));
   const summary=node("pre","support-intelligence__summary",String(data.summary||"No summary available."));result.append(summary);
   result.append(node("h5","","Suggested routing · staff decision required"));
   result.append(node("p","", "Category: "+statusLabel(data.routing?.recommendedCategory||ticket.ticket_category)+" · Priority: "+statusLabel(data.routing?.recommendedPriority||ticket.priority)));
   result.append(node("p","support-subtitle",String(data.routing?.reason||"Review the case before changing its routing.")));
   result.append(node("h5","","Suggested customer reply · draft only"));
   const draft=document.createElement("textarea");draft.className="support-intelligence__draft";draft.rows=7;draft.maxLength=1600;draft.value=String(data.replyDraft||"");draft.setAttribute("aria-label","Editable suggested customer reply");
   result.append(draft);
   const copy=node("button","admin-button admin-button--secondary","Copy draft");copy.type="button";
   copy.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(draft.value);assistStatus.textContent="Draft copied. Review it before using the existing reply action.";}catch{draft.focus();draft.select();assistStatus.textContent="Select and copy the draft manually, then review it before replying.";}});
   result.append(copy,node("p","support-subtitle","This is an editable suggestion, not a sent reply. Internal notes were excluded. Case records remain unchanged."));
   intelligence.append(result);assistStatus.textContent="Assistance prepared. Staff review is required.";
  }catch(error){assistStatus.textContent=error.message||"Support assistance could not be prepared.";}
  finally{assistButton.disabled=false;}
 });
 wrap.append(intelligence);
 if(canManage&&ticket.ticket_status!=="cancelled"){
  const actions=node("section","support-actions");actions.append(node("h4","","Case actions"));
  addAssignmentForm(actions,ticket);
  addEscalationForm(actions,ticket);
  const settings=node("div","support-settings");
  addSelectAction(settings,ticket,"status","Case status",["open","assigned","in_progress","waiting_for_customer","waiting_for_internal_team","resolved","closed","reopened"],ticket.ticket_status);
  addSelectAction(settings,ticket,"priority","Priority",["low","normal","high","urgent","critical"],ticket.priority);
  actions.append(settings);
  if(ticket.ticket_status!=="closed"&&ticket.ticket_status!=="cancelled")addMessageForm(actions,ticket,"public_reply","Reply to customer","Write a clear, helpful response. The customer will see this message.");
  addMessageForm(actions,ticket,"internal_note","Private team note","Add context for authorised Rewario staff. Customers cannot see internal notes.");
  wrap.append(actions);
 }else{
  wrap.append(node("p","admin-footnote",ticket.ticket_status==="cancelled"?"This case has been cancelled and cannot be changed.": "Read-only access. Contact a support supervisor if this case needs a response or update."));
 }
 detail.append(wrap);
}
async function load(keepId=selectedId){
 refresh.disabled=true;
 try{const data=await api();tickets=data.tickets||[];canManage=data.permissions?.can_manage===true;assignableTeams=data.assignableTeams||[];selectedId=keepId;renderList();queuePanel.hidden=false;announce("Authorised support queue loaded. Private team notes are visible only in this staff workspace.");}
 catch(e){announce(e.message,"error");if(e.status===401||e.status===403)queuePanel.hidden=true;}
 finally{refresh.disabled=false;}
}

async function loadCommunications(){
 const panel=document.getElementById("communications-inbox");
 const status=document.getElementById("communications-status");
 const list=document.getElementById("communications-list");
 const button=document.getElementById("communications-refresh");
 button.disabled=true;status.textContent="Loading authorised conversations…";list.replaceChildren();
 try{
  const url=new URL("/functions/v1/admin-communications-inbox",config.supabaseUrl);
  url.searchParams.set("channel",document.getElementById("communications-channel").value);
  url.searchParams.set("limit","50");
  const response=await fetch(url.href,{headers:{Authorization:"Bearer "+await token(),Accept:"application/json"},cache:"no-store",credentials:"omit",redirect:"error"});
  const payload=await response.json();
  if(!response.ok||payload?.success!==true){const error=new Error(payload?.message||"Communications inbox unavailable.");error.status=response.status;throw error;}
  const conversations=payload.data?.conversations||[];
  for(const conversation of conversations){
   const card=node("article","communications-card");
   const heading=node("div","communications-card__heading");
   heading.append(node("strong","",conversation.contact_display_name||conversation.contact_email||conversation.contact_phone||"Unverified contact"));
   heading.append(node("span","support-pill",String(conversation.channel||"").toUpperCase()));
   card.append(heading);
   card.append(node("p","support-subtitle",(conversation.contact_email||conversation.contact_phone||"Contact details unavailable")+" · "+statusLabel(conversation.conversation_status)+" · "+new Date(conversation.last_message_at).toLocaleString()));
   if(conversation.identity_linked&&conversation.identity_verified_at){
    card.append(node("p","support-subtitle","Verified Rewario customer account linked · "+new Date(conversation.identity_verified_at).toLocaleString()));
   }else if(conversation.identity_linked){
    card.append(node("p","support-subtitle","An existing account link has no matching verification evidence · manual review required."));
   }else if(conversation.channel==="whatsapp"&&conversation.provider_code==="meta_whatsapp"){
    const verifyButton=node("button","admin-button admin-button--secondary","Verify and link Rewario account");
    verifyButton.type="button";
    verifyButton.addEventListener("click",async()=>{
     if(!window.confirm("Check whether this WhatsApp sender number exactly matches a phone number already confirmed on a Rewario account? No account will be linked unless the confirmed numbers match."))return;
     verifyButton.disabled=true;
     try{
      const response=await fetch(new URL("/functions/v1/admin-communications-identity-match",config.supabaseUrl).href,{
       method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
       body:JSON.stringify({conversationId:conversation.id}),cache:"no-store",credentials:"omit",redirect:"error"
      });
      const result=await response.json();
      if(!response.ok||result?.success!==true)throw new Error(result?.message||"Customer verification could not be completed.");
      announce(result.message||"Identity check completed.",result.data?.matched?"success":"info");
      await loadCommunications();
     }catch(error){announce(error.message||"Customer verification could not be completed.","error");verifyButton.disabled=false;}
    });
    card.append(verifyButton);
    card.append(node("p","support-subtitle","Matching uses only the WhatsApp sender number and a phone number confirmed on a Rewario account. Provider display names are not identity evidence."));
   }else{
    card.append(node("p","support-subtitle","Account matching is unavailable for this channel until verified inbound email is connected."));
   }
   const assignment=conversation.assignment;
   if(assignment?.team?.team_name)card.append(node("p","support-subtitle","Assigned team: "+assignment.team.team_name+(assignment.assigned_user_id?" · individually assigned":"")));
   else card.append(node("p","support-subtitle","Unassigned · visible only to global Super Admin until routed."));
   const teams=payload.data?.assignableTeams||[];
   const members=payload.data?.assignableMembers||[];
   if(teams.length){
    const form=node("form","communications-assignment-form");
    const label=node("label","","Route to support team");
    const select=node("select","");select.required=true;select.id="communications-team-"+conversation.id;label.htmlFor=select.id;
    select.append(option("","Choose a team",false));
    for(const team of teams)select.append(option(team.id,team.team_name+" · "+statusLabel(team.team_type),team.id===assignment?.assigned_team_id));
    const staffLabel=node("label","","Assign to staff member (optional)");
    const staffSelect=node("select","");staffSelect.id="communications-staff-"+conversation.id;staffLabel.htmlFor=staffSelect.id;
    function refreshStaffOptions(){
     const selectedTeam=select.value;
     staffSelect.replaceChildren(option("","",""));
     staffSelect.firstChild.textContent="Team queue (no individual assignee)";
     for(const member of members.filter(item=>item.team_id===selectedTeam)){
      staffSelect.append(option(member.user_id,member.display_name+" · "+statusLabel(member.member_role),member.user_id===assignment?.assigned_user_id));
     }
    }
    refreshStaffOptions();select.addEventListener("change",refreshStaffOptions);
    const note=node("input","");note.type="text";note.maxLength=500;note.placeholder="Optional handover note";
    const save=node("button","admin-button admin-button--secondary","Save assignment");save.type="submit";
    form.append(label,select,staffLabel,staffSelect,note,save);
    form.addEventListener("submit",async event=>{
     event.preventDefault();
     if(!select.value){announce("Choose a support team.","error");return;}
     const selectedUser=staffSelect.value||null;
     if(select.value===assignment?.assigned_team_id&&selectedUser===(assignment?.assigned_user_id||null)){announce("This conversation already has that assignment.");return;}
     save.disabled=true;
     try{
      const response=await fetch(new URL("/functions/v1/admin-communications-assignment",config.supabaseUrl).href,{
       method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
       body:JSON.stringify({conversationId:conversation.id,teamId:select.value,assignedUserId:selectedUser,note:note.value.trim()||null}),
       cache:"no-store",credentials:"omit",redirect:"error"
      });
      const result=await response.json();
      if(!response.ok||result?.success!==true)throw new Error(result?.message||"Conversation assignment failed.");
      announce(result.message||"Conversation assigned.","success");await loadCommunications();
     }catch(error){announce(error.message||"Conversation assignment failed.","error");save.disabled=false;}
    });
    card.append(form);
   }
   if(conversation.support_ticket_id)card.append(node("p","support-subtitle","Linked support case: "+conversation.support_ticket_id));
   const thread=node("div","communications-card__thread");
   for(const message of (conversation.messages||[])){
    const item=node("article","communications-message");
    item.append(node("div","communications-message__head",String(message.direction||"").toUpperCase()+" · "+new Date(message.provider_timestamp).toLocaleString()));
    if(message.subject)item.append(node("strong","","Subject: "+message.subject));
    item.append(node("p","",message.message_text||"["+String(message.message_type||"message")+" message; media preview unavailable]"));
    if(message.direction==="inbound"&&message.channel==="email"){
     const auth=message.email_authentication_status||"unknown";
     item.append(node("small","communications-auth-status","Sender domain authentication: "+(auth==="authenticated"?"DMARC authenticated":auth==="failed"?"Authentication failed":"Not verified")));
    }
    const attachmentList=Array.isArray(message.attachments)?message.attachments:[];
    if(attachmentList.length){
     const files=node("ul","communications-message__attachments");
     for(const attachment of attachmentList){
      const file=node("li","communications-message__attachment");
      const size=Number.isFinite(Number(attachment.byte_size))?Math.round(Number(attachment.byte_size)/1024)+" KB":"size unavailable";
      file.append(node("span","",String(attachment.filename||"Email attachment")+" · "+String(attachment.content_type||"unknown type")+" · "+size));
      if(attachment.attachment_status==="quarantined")file.append(node("small","communications-attachment-status","Stored privately · awaiting malware scan · not downloadable"));
      else if(attachment.attachment_status==="rejected")file.append(node("small","communications-attachment-status","Rejected by file safety checks"));
      else if(attachment.id&&conversation.channel==="email"&&payload.data?.permissions?.can_send_email_reply===true){
       const quarantine=node("button","admin-button admin-button--secondary","Quarantine for security review");quarantine.type="button";
       quarantine.addEventListener("click",async()=>{
        if(!window.confirm("Retrieve this attachment into Rewario's private quarantine? It will remain unavailable until malware scanning is integrated."))return;
        quarantine.disabled=true;
        try{
         const response=await fetch(new URL("/functions/v1/admin-communications-attachment-quarantine",config.supabaseUrl).href,{
          method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
          body:JSON.stringify({conversationId:conversation.id,attachmentId:attachment.id}),cache:"no-store",credentials:"omit",redirect:"error"
         });
         const result=await response.json();
         if(!response.ok||result?.success!==true)throw new Error(result?.message||"Attachment quarantine failed.");
         announce(result.message||"Attachment stored privately.","success");await loadCommunications();
        }catch(error){announce(error.message||"Attachment quarantine failed.","error");quarantine.disabled=false;}
       });
       file.append(quarantine);
      }
      files.append(file);
     }
     item.append(files);
    }
    thread.append(item);
   }
   if(conversation.channel==="email"&&payload.data?.permissions?.can_send_email_reply===true){
    const form=node("form","communications-reply-form");
    form.append(node("strong","","Reply to "+String(conversation.contact_email||"email contact")));
    const guidance=node("p","support-subtitle","Plain-text email reply. It will be sent only after you confirm the action.");
    const draft=document.createElement("textarea");draft.rows=4;draft.maxLength=5000;draft.required=true;draft.placeholder="Write your reply…";draft.setAttribute("aria-label","Email reply");
    const send=node("button","admin-button admin-button--primary","Approve & send reply");send.type="submit";
    const replyStatus=node("small","communications-reply-status","");
    form.append(guidance,draft,send,replyStatus);
    form.addEventListener("submit",async(event)=>{
     event.preventDefault();const text=draft.value.trim();if(!text){announce("Write a reply before sending.","error");return;}
     if(!window.confirm("Send this email reply now to "+String(conversation.contact_email||"the sender")+"? This sends a real email."))return;
     const idempotencyKey=form.dataset.idempotencyKey||(crypto.randomUUID?crypto.randomUUID():null);
     if(!idempotencyKey){announce("This browser cannot create a secure send reference. Refresh and try again.","error");return;}
     form.dataset.idempotencyKey=idempotencyKey;send.disabled=true;replyStatus.textContent="Submitting approved reply…";
     try{
      const response=await fetch(new URL("/functions/v1/admin-communications-email-reply",config.supabaseUrl).href,{
       method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
       body:JSON.stringify({conversationId:conversation.id,messageText:text,idempotencyKey}),cache:"no-store",credentials:"omit",redirect:"error"
      });
      const result=await response.json();
      if(!response.ok||result?.success!==true)throw new Error(result?.message||"Email reply could not be sent.");
      delete form.dataset.idempotencyKey;draft.value="";replyStatus.textContent="Reply sent.";announce(result.message||"Email reply sent.","success");await loadCommunications();
     }catch(error){replyStatus.textContent=error.message||"Reply send could not be confirmed. Retry this same approval.";announce(replyStatus.textContent,"error");send.disabled=false;}
    });
    card.append(form);
   }
   const whatsappStatuses=Array.isArray(conversation.whatsappReplyStatuses)?conversation.whatsappReplyStatuses:[];
   if(whatsappStatuses.length){
    const statusPanel=node("div","communications-whatsapp-statuses");
    statusPanel.append(node("strong","","WhatsApp delivery"));
    whatsappStatuses.slice(0,5).forEach(reply=>{
     const state=String(reply.reply_status||"unknown").replace(/_/g," ");
     const when=reply.last_status_at||reply.created_at;
     statusPanel.append(node("p","",String(reply.template_key||"Support template").replace(/_/g," ")+" · "+state+" · "+new Date(when).toLocaleString()));
    });
    card.append(statusPanel);
   }
   const whatsappPreference=conversation.whatsappPreference||null;
   if(conversation.channel==="whatsapp"&&whatsappPreference){
    const preferencePanel=node("div","communications-whatsapp-statuses");
    const optedOut=whatsappPreference.preference_status==="opted_out";
    preferencePanel.append(node("strong","",optedOut?"WhatsApp replies suppressed":"WhatsApp customer preference"));
    preferencePanel.append(node("p","",optedOut
      ?"This customer asked Rewario to stop WhatsApp messages. Replies are blocked until the customer explicitly sends START or UNSTOP."
      :"The customer has explicitly opted back in to WhatsApp support messages."));
    if(whatsappPreference.effective_at)preferencePanel.append(node("small","", "Updated "+new Date(whatsappPreference.effective_at).toLocaleString()));
    card.append(preferencePanel);
   }
   if(conversation.channel==="whatsapp"&&payload.data?.permissions?.can_send_whatsapp_reply===true&&whatsappPreference?.preference_status!=="opted_out"){
    const templates=Array.isArray(payload.data?.whatsapp_support_templates)?payload.data.whatsapp_support_templates:[];
    if(templates.length){
     const form=node("form","communications-reply-form");
     form.append(node("strong","","Reply through WhatsApp"));
     const guidance=node("p","support-subtitle","Choose an approved support template and complete its fields. Sending requires confirmation and is available only within the customer's 24-hour service window.");
     const select=document.createElement("select");select.required=true;select.setAttribute("aria-label","Approved WhatsApp support template");
     templates.forEach(t=>{const opt=document.createElement("option");opt.value=String(t.key);opt.textContent=String(t.label||t.key);opt.dataset.count=String(t.parameterCount);select.append(opt);});
     const fields=node("div","communications-whatsapp-parameters");
     const statusText=node("small","communications-reply-status","");
     const send=node("button","admin-button admin-button--primary","Approve & send WhatsApp reply");send.type="submit";
     const renderFields=()=>{fields.replaceChildren();const count=Number(select.selectedOptions[0]?.dataset.count||0);for(let index=0;index<count;index++){const input=document.createElement("input");input.type="text";input.maxLength=1024;input.required=true;input.placeholder="Template text "+(index+1);input.setAttribute("aria-label","WhatsApp template text "+(index+1));fields.append(input);}};
     select.addEventListener("change",renderFields);renderFields();
     form.append(guidance,select,fields,send,statusText);
     form.addEventListener("submit",async(event)=>{
      event.preventDefault();const templateKey=select.value;const bodyParameters=Array.from(fields.querySelectorAll("input")).map(input=>input.value.trim());
      if(bodyParameters.some(value=>!value)){announce("Complete every template field before sending.","error");return;}
      if(!window.confirm("Send this approved WhatsApp template reply to the customer now? This sends a real WhatsApp message."))return;
      const idempotencyKey=form.dataset.idempotencyKey||(crypto.randomUUID?crypto.randomUUID():null);
      if(!idempotencyKey){announce("This browser cannot create a secure send reference. Refresh and try again.","error");return;}
      form.dataset.idempotencyKey=idempotencyKey;send.disabled=true;statusText.textContent="Submitting approved WhatsApp reply…";
      try{
       const response=await fetch(new URL("/functions/v1/admin-communications-whatsapp-reply",config.supabaseUrl).href,{
        method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
        body:JSON.stringify({conversationId:conversation.id,templateKey,bodyParameters,idempotencyKey}),cache:"no-store",credentials:"omit",redirect:"error"
       });
       const result=await response.json();if(!response.ok||result?.success!==true)throw new Error(result?.message||"WhatsApp reply could not be sent.");
       delete form.dataset.idempotencyKey;statusText.textContent="Accepted by Meta; awaiting delivery status.";announce(result.message||"WhatsApp reply accepted.","success");await loadCommunications();
      }catch(error){statusText.textContent=error.message||"WhatsApp send could not be confirmed. Do not create a second send while the outcome is uncertain.";announce(statusText.textContent,"error");send.disabled=false;}
     });
     card.append(form);
    }else card.append(node("p","support-subtitle","WhatsApp replies are unavailable until approved support templates are configured."));
   }
   card.append(thread);list.append(card);
  }
  status.textContent=conversations.length+" conversation(s) loaded. Contact metadata is unverified and does not establish account ownership.";
  panel.hidden=false;
 }catch(error){status.textContent=error.message||"Communications inbox unavailable.";panel.hidden=error.status===403;}
 finally{button.disabled=false;}
}

async function start(){
 try{config=getRuntimeConfig();client=getSupabaseClient();const {data,error}=await client.auth.getUser();if(error||!data?.user){identity.textContent="Not signed in";announce("Sign in with an authorised Rewario support account to continue.","error");return;}identity.textContent=data.user.email||"Authenticated staff member";signOut.hidden=false;await load();await loadCommunications();await loadSlaPolicies();}
 catch(e){announce(e.message||"The support workspace could not start.","error");}
}
filter.addEventListener("change",()=>load(null));refresh.addEventListener("click",()=>load());
document.getElementById("communications-refresh").addEventListener("click",loadCommunications);
document.getElementById("communications-channel").addEventListener("change",loadCommunications);
signOut.addEventListener("click",async()=>{signOut.disabled=true;try{await client.auth.signOut();globalThis.location.assign("/auth/login.html");}catch{announce("Sign out could not be confirmed.","error");signOut.disabled=false;}});
start();

const slaPanel=document.getElementById("sla-policy-panel");
const slaForm=document.getElementById("sla-policy-form");
const slaList=document.getElementById("sla-policy-list");
const slaCategory=document.getElementById("sla-category");
const slaFields={
 id:document.getElementById("sla-policy-id"),code:document.getElementById("sla-code"),name:document.getElementById("sla-name"),
 country:document.getElementById("sla-country"),state:document.getElementById("sla-state"),city:document.getElementById("sla-city"),
 category:document.getElementById("sla-category"),priority:document.getElementById("sla-priority"),
 first:document.getElementById("sla-first"),resolution:document.getElementById("sla-resolution"),clockMode:document.getElementById("sla-clock-mode"),active:document.getElementById("sla-active")
};
const slaCategories=["account","payments","digital_gifts","physical_surprises","marketplace","delivery","rewards","referrals","travel","mobility","merchant","partner","technical","complaint","suggestion","other"];
let slaPolicies=[];
let slaWarningPolicies=[];
for(const value of slaCategories)slaCategory.append(option(value,statusLabel(value),false));
async function slaRequest(method="GET",body){
 const response=await fetch(new URL("/functions/v1/admin-support-sla",config.supabaseUrl).href,{
  method,headers:{Authorization:"Bearer "+await token(),Accept:"application/json",...(body?{"Content-Type":"application/json"}:{})},
  ...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"
 });
 let payload;try{payload=await response.json()}catch{throw new Error("The SLA service returned an unreadable response.");}
 if(!response.ok||payload?.success!==true){const e=new Error(payload?.message||"Support SLA policies are unavailable.");e.status=response.status;throw e;}
 return payload.data;
}
function resetSlaForm(){slaForm.reset();slaFields.id.value="";slaFields.first.value="30";slaFields.resolution.value="1440";slaFields.clockMode.value="calendar_minutes";slaForm.hidden=true;}
function editSlaPolicy(policy){
 slaFields.id.value=policy.id;slaFields.code.value=policy.policy_code;slaFields.name.value=policy.policy_name;
 slaFields.country.value=policy.country_code||"";slaFields.state.value=policy.state_code||"";slaFields.city.value=policy.city_code||"";
 slaFields.category.value=policy.ticket_category||"";slaFields.priority.value=policy.minimum_priority||"";
 slaFields.first.value=policy.first_response_minutes;slaFields.resolution.value=policy.resolution_minutes;slaFields.clockMode.value=policy.sla_clock_mode||"calendar_minutes";slaFields.active.checked=policy.is_active===true;
 slaForm.hidden=false;slaForm.scrollIntoView({behavior:"smooth",block:"nearest"});
}
function renderSlaPolicies(){
 slaList.replaceChildren();
 if(!slaPolicies.length){slaList.append(node("p","support-empty-state","No SLA policies have been configured yet."));return;}
 for(const policy of slaPolicies){
  const card=node("article","sla-policy-card");
  const title=node("div","sla-policy-card__title");title.append(node("strong","",policy.policy_name),node("span",policy.is_active?"sla-state sla-state--active":"sla-state",policy.is_active?"Active":"Inactive"));
  card.append(title,node("p","",policy.policy_code+" · "+[policy.city_code,policy.state_code,policy.country_code].filter(Boolean).join(", ")+" · "+statusLabel(policy.ticket_category||"all categories")));
  card.append(node("p","sla-policy-card__targets","First response: "+policy.first_response_minutes+" min · Resolution: "+policy.resolution_minutes+" min · Minimum priority: "+(policy.minimum_priority||"Any")));
  card.append(node("p","support-subtitle","Clock: "+(policy.sla_clock_mode==="business_minutes"?"Regional business minutes":"Calendar minutes (24/7)")));
  const actions=node("div","sla-policy-card__actions");
  const edit=node("button","admin-button admin-button--secondary","Edit");edit.type="button";edit.addEventListener("click",()=>editSlaPolicy(policy));actions.append(edit);
  if(policy.is_active){const deactivate=node("button","admin-button admin-button--secondary","Deactivate");deactivate.type="button";deactivate.addEventListener("click",async()=>{if(!confirm("Deactivate this SLA policy for new tickets? Existing ticket deadlines will remain unchanged."))return;deactivate.disabled=true;try{await slaRequest("POST",{action:"deactivate",policyId:policy.id,idempotencyKey:crypto.randomUUID()});announce("SLA policy deactivated. Existing ticket deadlines are unchanged.","success");await loadSlaPolicies();}catch(e){announce(e.message,"error");deactivate.disabled=false;}});actions.append(deactivate);}
  card.append(actions);slaList.append(card);
 }
}
async function loadSlaPolicies(){
 try{const data=await slaRequest();slaPolicies=data.policies||[];slaWarningPolicies=data.warningPolicies||[];slaPanel.hidden=false;renderSlaPolicies();renderSlaWarningPolicies();}
 catch(e){slaPanel.hidden=true;if(e.status!==403)announce(e.message,"error");}
}
document.getElementById("sla-sweep").addEventListener("click",async event=>{
 const button=event.currentTarget;button.disabled=true;
 try{
  const result=await slaRequest("POST",{action:"sweep"});
  const data=result||{};
  announce("SLA check complete: "+Number(data.response_breaches||0)+" first-response breach(es), "+Number(data.resolution_breaches||0)+" resolution breach(es) newly recorded.","success");
 }catch(e){announce(e.message,"error");}finally{button.disabled=false;}
});
document.getElementById("sla-new").addEventListener("click",()=>{resetSlaForm();slaForm.hidden=false;});
document.getElementById("sla-cancel").addEventListener("click",resetSlaForm);
slaForm.addEventListener("submit",async event=>{
 event.preventDefault();
 const first=Number(slaFields.first.value),resolution=Number(slaFields.resolution.value);
 if(!Number.isInteger(first)||!Number.isInteger(resolution)||resolution<first){announce("Resolution time must be at least as long as first-response time.","error");return;}
 const button=slaForm.querySelector('button[type="submit"]');button.disabled=true;
 try{
  await slaRequest("POST",{action:"save",policyId:slaFields.id.value||null,policyCode:slaFields.code.value.trim().toLowerCase(),policyName:slaFields.name.value.trim(),countryCode:slaFields.country.value.trim().toUpperCase()||null,stateCode:slaFields.state.value.trim()||null,cityCode:slaFields.city.value.trim()||null,ticketCategory:slaFields.category.value||null,minimumPriority:slaFields.priority.value||null,firstResponseMinutes:first,resolutionMinutes:resolution,slaClockMode:slaFields.clockMode.value,isActive:slaFields.active.checked,idempotencyKey:crypto.randomUUID()});
  announce("Support SLA policy saved. Existing ticket deadlines were not changed.","success");resetSlaForm();await loadSlaPolicies();
 }catch(e){announce(e.message,"error");}finally{button.disabled=false;}
});

const slaWarningList=document.getElementById("sla-warning-list");
function renderSlaWarningPolicies(){
 slaWarningList.replaceChildren();
 for(const policy of slaWarningPolicies){
  const card=node("article","sla-policy-card");
  const heading=node("div","sla-policy-card__title");
  heading.append(node("strong","",policy.event_type==="sla_first_response_warning"?"First-response warning":"Resolution warning"));
  card.append(heading);
  const thresholdLabel=node("label","","Warn before deadline (SLA minutes)");
  const threshold=document.createElement("input");threshold.type="number";threshold.min="1";threshold.max="10080";threshold.required=true;threshold.value=String(policy.threshold_minutes);thresholdLabel.append(threshold);card.append(thresholdLabel);
  const enabledLabel=node("label","","Enable warning");const enabled=document.createElement("input");enabled.type="checkbox";enabled.checked=policy.is_enabled===true;enabledLabel.prepend(enabled);card.append(enabledLabel);
  const assignedLabel=node("label","","Notify assigned staff");const assigned=document.createElement("input");assigned.type="checkbox";assigned.checked=policy.notify_assigned_staff===true;assignedLabel.prepend(assigned);card.append(assignedLabel);
  const leadsLabel=node("label","","Notify team leads");const leads=document.createElement("input");leads.type="checkbox";leads.checked=policy.notify_team_leads===true;leadsLabel.prepend(leads);card.append(leadsLabel);
  const adminsLabel=node("label","","Notify global Super Admins");const admins=document.createElement("input");admins.type="checkbox";admins.checked=policy.notify_global_super_admins===true;adminsLabel.prepend(admins);card.append(adminsLabel);
  const save=node("button","admin-button admin-button--secondary","Save warning settings");save.type="button";
  save.addEventListener("click",async()=>{
   const minutes=Number(threshold.value);
   if(!Number.isInteger(minutes)||minutes<1||minutes>10080){announce("Enter a warning threshold between 1 and 10,080 SLA minutes.","error");return;}
   save.disabled=true;
   try{
    await slaRequest("POST",{action:"warning-policy-save",eventType:policy.event_type,isEnabled:enabled.checked,
     thresholdMinutes:minutes,notifyAssignedStaff:assigned.checked,notifyTeamLeads:leads.checked,
     notifyGlobalSuperAdmins:admins.checked});
    announce("SLA warning settings saved.","success");await loadSlaPolicies();
   }catch(e){announce(e.message,"error");}finally{save.disabled=false;}
  });
  card.append(save);slaWarningList.append(card);
 }
}
document.getElementById("sla-warning-sweep").addEventListener("click",async event=>{
 const button=event.currentTarget;button.disabled=true;
 try{
  const result=await slaRequest("POST",{action:"warning-sweep"});
  announce("Warning check complete: "+Number(result?.first_response_warnings||0)+" first-response and "+
   Number(result?.resolution_warnings||0)+" resolution warning(s) recorded for staff.","success");
 }catch(e){announce(e.message,"error");}finally{button.disabled=false;}
});

const reportStatus=document.getElementById("sla-report-status");
const reportMetrics=document.getElementById("sla-report-metrics");
const reportDaily=document.getElementById("sla-report-daily");
const reportFrom=document.getElementById("sla-report-from");
const reportTo=document.getElementById("sla-report-to");
function localDateInput(date){
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Lagos",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);
 const values=Object.fromEntries(parts.map(p=>[p.type,p.value]));
 return values.year+"-"+values.month+"-"+values.day;
}
function reportCard(label,value,note){
 const card=node("article","sla-report__metric");
 card.append(node("span","",label),node("strong","",Number.isFinite(Number(value))?new Intl.NumberFormat("en-NG",{maximumFractionDigits:2}).format(Number(value)):"—"));
 if(note)card.append(node("small","",note));return card;
}
async function loadSlaReport(){
 const from=reportFrom.value,to=reportTo.value;
 if(!from||!to||from>to){announce("Choose a valid start and end date.","error");return;}
 const fromDate=new Date(from+"T00:00:00+01:00"),toDate=new Date(to+"T00:00:00+01:00");toDate.setDate(toDate.getDate()+1);
 if(toDate-fromDate>90*24*60*60*1000){announce("Reports can cover no more than 90 days.","error");return;}
 const button=document.getElementById("sla-report-run");button.disabled=true;
 reportStatus.textContent="Loading aggregate SLA performance…";reportMetrics.replaceChildren();reportDaily.replaceChildren();
 try{
  const url=new URL("/functions/v1/admin-support-sla-report",config.supabaseUrl);
  url.searchParams.set("from",fromDate.toISOString());url.searchParams.set("to",toDate.toISOString());
  const response=await fetch(url.href,{headers:{Authorization:"Bearer "+await token(),Accept:"application/json"},cache:"no-store",credentials:"omit",redirect:"error"});
  let payload;try{payload=await response.json()}catch{throw new Error("The SLA report service returned an unreadable response.");}
  if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"The SLA report could not be loaded.");
  const data=payload.data,summary=data?.summary;
  if(!summary||!Array.isArray(data.daily))throw new Error("The SLA report returned incomplete aggregate data.");
  const cards=[
   ["Tickets created",summary.tickets_total,"Selected reporting period"],["SLA tracked",summary.sla_tracked,"Tickets with an SLA milestone"],
   ["First-response breaches",summary.first_response_breached,"Recorded missed deadlines"],["Resolution breaches",summary.resolution_breached,"Recorded missed deadlines"],
   ["Average first response",summary.avg_first_response_minutes??"—","Minutes from ticket creation"],["Average resolution",summary.avg_resolution_minutes??"—","Minutes from ticket creation"],
   ["Currently open",summary.currently_open,"Tickets created in this period"],["Currently paused",summary.currently_paused,"Waiting for customer"],
   ["First-response warnings",summary.first_response_warnings,"Staff-only warnings"],["Resolution warnings",summary.resolution_warnings,"Staff-only warnings"]
  ];
  for(const item of cards)reportMetrics.append(reportCard(...item));
  reportDaily.append(node("h4","","Daily ticket and breach trend"));
  if(!data.daily.length)reportDaily.append(node("p","support-empty-state","No tickets were created during this period."));
  else{
   const table=document.createElement("table");table.className="sla-report__table";
   const thead=document.createElement("thead"),headRow=document.createElement("tr");
   for(const label of ["Date (WAT)","Tickets","Response breaches","Resolution breaches"]){const th=document.createElement("th");th.scope="col";th.textContent=label;headRow.append(th);}
   thead.append(headRow);const tbody=document.createElement("tbody");
   for(const day of data.daily){const tr=document.createElement("tr");for(const value of [day.date,day.tickets,day.first_response_breaches,day.resolution_breaches]){const td=document.createElement("td");td.textContent=String(value);tr.append(td);}tbody.append(tr);}
   table.append(thead,tbody);reportDaily.append(table);
  }
  reportStatus.textContent="Report generated: "+new Intl.DateTimeFormat("en-NG",{dateStyle:"medium",timeZone:"Africa/Lagos"}).format(new Date(data.from))+" – "+new Intl.DateTimeFormat("en-NG",{dateStyle:"medium",timeZone:"Africa/Lagos"}).format(new Date(new Date(data.to).getTime()-1))+" (WAT).";
 }catch(error){reportStatus.textContent=error.message;announce(error.message,"error");}
 finally{button.disabled=false;}
}
const today=new Date(),monthAgo=new Date(today);monthAgo.setDate(monthAgo.getDate()-29);
reportFrom.value=localDateInput(monthAgo);reportTo.value=localDateInput(today);
document.getElementById("sla-report-run").addEventListener("click",loadSlaReport);
