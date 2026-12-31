/** Explicitly approved, assignment-scoped Resend email reply. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";
import { evaluateCommunicationDelivery } from "../_shared/communication-channel-consent.ts";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
const POLICY={name:"admin-communications-email-reply",limit:10,windowSeconds:900};
function env(name:string){const value=Deno.env.get(name)?.trim();if(!value)throw new Error("Email reply sending is not configured.");return value;}
function json(status:number,message:string){return new Response(JSON.stringify({success:false,message}),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 let body:Record<string,unknown>;
 const declaredBodyLength=Number(request.headers.get("content-length")??"0");
 if(declaredBodyLength>32768)return badRequestResponse("Email reply request is too large.",{requestId:context.requestId});
 try{const rawBody=await request.text();if(new TextEncoder().encode(rawBody).byteLength>32768)throw new Error();const value=JSON.parse(rawBody);if(!value||typeof value!=="object"||Array.isArray(value))throw new Error();body=value as Record<string,unknown>;}
 catch{return badRequestResponse("Enter a valid email reply.",{requestId:context.requestId});}
 const conversationId=typeof body.conversationId==="string"?body.conversationId:"";
 const messageText=typeof body.messageText==="string"?body.messageText.trim():"";
 const idempotencyKey=typeof body.idempotencyKey==="string"?body.idempotencyKey:"";
 if(!UUID.test(conversationId)||!UUID.test(idempotencyKey)||messageText.length<1||messageText.length>5000)return badRequestResponse("Check the reply and try again. Replies must be 1–5,000 characters.",{requestId:context.requestId});
 const [rolesResult,directResult]=await Promise.all([
  service.from("user_roles").select("role_key,scope_type,scope_id").eq("user_id",user.id),
  service.from("user_permissions").select("permission_key,expires_at").eq("user_id",user.id).eq("permission_key","manage_support_tickets"),
 ]);
 if(rolesResult.error||directResult.error)throw new Error("Reply permissions could not be verified.");
 const roles=rolesResult.data??[];
 const globalAdmin=roles.some((r:{role_key:string;scope_type:string;scope_id:string})=>r.role_key==="super_admin"&&r.scope_type==="global"&&r.scope_id==="*");
 const roleKeys=[...new Set(roles.map((r:{role_key:string})=>r.role_key))];
 const rolePerms=roleKeys.length?await service.from("role_permissions").select("permission_key").in("role_key",roleKeys):{data:[],error:null};
 if(rolePerms.error)throw new Error("Reply permissions could not be verified.");
 const manage=new Set([...(rolePerms.data??[]).map((x:{permission_key:string})=>x.permission_key),...(directResult.data??[]).filter((x:{expires_at:string|null})=>!x.expires_at||Date.parse(x.expires_at)>Date.now()).map((x:{permission_key:string})=>x.permission_key)]).has("manage_support_tickets");
 if(!globalAdmin&&!manage)return json(403,"You need support-management permission to send customer email replies.");
 const conversation=await service.from("communication_conversations").select("id,channel,provider_code,provider_account_id,external_contact_id").eq("id",conversationId).maybeSingle();
 if(conversation.error||!conversation.data)return json(404,"Conversation not found.");
 const c=conversation.data;
 if(c.channel!=="email"||c.provider_code!=="resend"||typeof c.external_contact_id!=="string")return badRequestResponse("Only inbound email conversations can receive email replies.",{requestId:context.requestId});
 if(!globalAdmin){
  const [memberships,assignment]=await Promise.all([
   service.from("regional_support_team_members").select("team_id,member_role").eq("user_id",user.id).eq("member_status","active"),
   service.from("communication_conversation_assignments").select("assigned_team_id,assigned_user_id").eq("conversation_id",conversationId).eq("assignment_status","active").maybeSingle(),
  ]);
  if(memberships.error||assignment.error)throw new Error("Conversation assignment could not be verified.");
  const ms=memberships.data??[],a=assignment.data;
  const allowed=!!a&&(a.assigned_user_id===user.id||ms.some((m:{team_id:string;member_role:string})=>m.team_id===a.assigned_team_id&&(a.assigned_user_id===null||m.member_role==="team_lead")));
  if(!allowed)return json(403,"This conversation is outside your active support assignment.");
 }
 const consent=await evaluateCommunicationDelivery(service,{channel:"email",purpose:"support",providerCode:"resend",
  providerAccountId:String(c.provider_account_id).toLowerCase(),externalContactId:String(c.external_contact_id).toLowerCase()});
 if(!consent.allowed){
  if(consent.reason==="lookup_failed")throw new Error("The customer's email messaging preference could not be verified.");
  return json(409,consent.reason==="opted_out"?"This customer has opted out of email support replies. No email reply can be sent.":"The customer's email support preference is not valid for delivery.");
 }
 const latest=await service.from("communication_messages").select("subject,email_message_id,email_references").eq("conversation_id",conversationId).not("email_message_id","is",null).order("provider_timestamp",{ascending:false}).limit(1).maybeSingle();
 if(latest.error||!latest.data||typeof latest.data.email_message_id!=="string")return badRequestResponse("The original email thread headers are unavailable, so a threaded reply cannot be sent.",{requestId:context.requestId});
 const inReplyTo=latest.data.email_message_id;
 const references=[...new Set([...(Array.isArray(latest.data.email_references)?latest.data.email_references:[]),inReplyTo])].filter((x):x is string=>typeof x==="string"&&/^<[^<>\s]{1,500}>$/.test(x)).slice(-20);
 const subjectRaw=typeof latest.data.subject==="string"?latest.data.subject.replace(/[\r\n]+/g," ").trim().slice(0,500):"";
 const subject=/^re\s*:/i.test(subjectRaw)?subjectRaw:"Re: "+(subjectRaw||"Rewario Support");
 const fromEmail=env("RESEND_SUPPORT_FROM_EMAIL").toLowerCase();
 if(fromEmail!==String(c.provider_account_id).toLowerCase())return json(503,"The verified Rewario support sender does not match this inbox address.");
 const apiKey=env("RESEND_SENDING_API_KEY");
 const fingerprintBytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify({conversationId,to:c.external_contact_id,from:fromEmail,subject,messageText,inReplyTo,references})));
 const fingerprint=Array.from(new Uint8Array(fingerprintBytes)).map(x=>x.toString(16).padStart(2,"0")).join("");
 const existing=await service.from("communication_outbound_replies").select("*").eq("idempotency_key",idempotencyKey).maybeSingle();
 if(existing.error)throw new Error("The approved reply record could not be checked.");
 let reply:Record<string,any>;
 if(existing.data){
  const old=existing.data;
  reply=old;
  if(old.conversation_id!==conversationId||old.message_text!==messageText||old.recipient_email!==c.external_contact_id||old.from_email!==fromEmail)return json(409,"This approval key was already used for a different reply.");
  if(old.reply_status==="sent"){
   const msg=await service.from("communication_messages").upsert({conversation_id:conversationId,channel:"email",provider_code:"resend",provider_message_id:old.provider_message_id,direction:"outbound",message_type:"text",subject:old.subject,message_text:old.message_text,provider_timestamp:old.sent_at,email_message_id:old.email_message_id,email_in_reply_to:old.in_reply_to,email_references:old.references_header},{onConflict:"provider_code,provider_message_id",ignoreDuplicates:true});
   if(msg.error)throw new Error("The sent reply record could not be reconciled.");
   await service.from("communication_outbound_reply_events").insert({reply_id:old.id,conversation_id:conversationId,actor_user_id:user.id,event_type:"send_succeeded",request_id:context.requestId,event_metadata:{provider_message_id:old.provider_message_id,reconciled:true}});
   return successResponse({status:"sent",providerMessageId:old.provider_message_id},"This approved reply was already sent.",{requestId:context.requestId,cacheControl:"no-store"});
  }
  if(Date.now()-Date.parse(old.created_at)>23*60*60*1000)return json(409,"The provider's 24-hour idempotency window has elapsed. A Super Admin must reconcile this reply before retrying.");
 }else{
  const inserted=await service.from("communication_outbound_replies").insert({
   conversation_id:conversationId,created_by:user.id,approved_by:user.id,recipient_email:c.external_contact_id,
   from_email:fromEmail,subject,message_text:messageText,in_reply_to:inReplyTo,references_header:references,
   idempotency_key:idempotencyKey,payload_fingerprint:fingerprint,reply_status:"approved",approved_at:new Date().toISOString(),
  }).select("*").single();
  if(inserted.error)throw new Error("The reply approval could not be recorded.");
  reply=inserted.data;
  const approvalAudit=await service.from("communication_outbound_reply_events").insert({reply_id:inserted.data.id,conversation_id:conversationId,actor_user_id:user.id,event_type:"approved",request_id:context.requestId,event_metadata:{channel:"email"}});
  if(approvalAudit.error)throw new Error("The reply approval audit could not be recorded.");
 }
 const sendingUpdate=await service.from("communication_outbound_replies").update({reply_status:"sending",updated_at:new Date().toISOString()}).eq("id",reply.id).in("reply_status",["approved","sending","failed"]);
 if(sendingUpdate.error)throw new Error("The approved reply could not be claimed for sending.");
 const startAudit=await service.from("communication_outbound_reply_events").insert({reply_id:reply.id,conversation_id:conversationId,actor_user_id:user.id,event_type:"send_started",request_id:context.requestId,event_metadata:{}});
 if(startAudit.error)throw new Error("The send audit could not be recorded; no email was sent.");
 const fromName=(Deno.env.get("RESEND_SUPPORT_FROM_NAME")||"Rewario Support").replace(/[\r\n\u0000-\u001f]/g," ").trim().slice(0,80);
 const payload={from:fromName+" <"+fromEmail+">",to:[c.external_contact_id],subject:reply.subject,text:reply.message_text,headers:{"In-Reply-To":reply.in_reply_to,"References":reply.references_header.join(" ")}};
 let response:Response;
 try{response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+apiKey,"Content-Type":"application/json","Accept":"application/json","Idempotency-Key":"rewario-support-reply/"+idempotencyKey,"User-Agent":"Rewario-Support/1.0"},body:JSON.stringify(payload),signal:AbortSignal.timeout(20000),redirect:"error"});}
 catch{
  return json(503,"The email provider response is uncertain. Retry this same approved reply; the provider idempotency key prevents duplicate delivery.");
 }
 const responseText=await response.text();let responseBody:Record<string,unknown>={};try{responseBody=JSON.parse(responseText);}catch{/* do not expose provider response */}
 if(!response.ok){
  const code=typeof responseBody.name==="string"?responseBody.name:typeof responseBody.code==="string"?responseBody.code:"provider_error_"+response.status;
  await service.from("communication_outbound_replies").update({reply_status:"failed",provider_error_code:code.slice(0,80),updated_at:new Date().toISOString()}).eq("id",reply.id);
  const failedAudit=await service.from("communication_outbound_reply_events").insert({reply_id:reply.id,conversation_id:conversationId,actor_user_id:user.id,event_type:"send_failed",request_id:context.requestId,event_metadata:{provider_status:response.status,provider_error_code:code.slice(0,80)}});
  if(failedAudit.error)throw new Error("The provider rejected the email and the failure audit could not be recorded.");
  return json(502,"The email provider did not accept the reply. Review the sender configuration and retry the same approval.");
 }
 const providerMessageId=typeof responseBody.id==="string"?responseBody.id:typeof responseBody.data==="object"&&responseBody.data&&typeof (responseBody.data as Record<string,unknown>).id==="string"?(responseBody.data as Record<string,unknown>).id as string:null;
 if(!providerMessageId)return json(502,"The provider response did not include a message identifier. Retry this same approved reply.");
 let sentEmailMessageId=typeof responseBody.message_id==="string"&&/^<[^<>\\s]{1,500}>$/.test(responseBody.message_id)?responseBody.message_id:null;
 const receivingKey=Deno.env.get("RESEND_RECEIVING_API_KEY")?.trim();
 if(!sentEmailMessageId&&receivingKey){
  try{
   const metadata=await fetch("https://api.resend.com/emails/"+encodeURIComponent(providerMessageId),{headers:{Authorization:"Bearer "+receivingKey,Accept:"application/json","User-Agent":"Rewario-Support/1.0"},signal:AbortSignal.timeout(10000),redirect:"error"});
   if(metadata.ok){const value=await metadata.json();if(typeof value.message_id==="string"&&/^<[^<>\\s]{1,500}>$/.test(value.message_id))sentEmailMessageId=value.message_id;}
  }catch{/* The send is still successful; the next inbound message can restore thread linkage. */}
 }
 const sentAt=new Date().toISOString();
 const saved=await service.from("communication_outbound_replies").update({reply_status:"sent",provider_message_id:providerMessageId,email_message_id:sentEmailMessageId,sent_at:sentAt,updated_at:sentAt,provider_error_code:null}).eq("id",reply.id);
 if(saved.error)throw new Error("The provider accepted the email but its delivery record could not be updated. Retry the same approval to reconcile.");
 const messageInsert=await service.from("communication_messages").upsert({
  conversation_id:conversationId,channel:"email",provider_code:"resend",provider_message_id:providerMessageId,
  direction:"outbound",message_type:"text",subject:reply.subject,message_text:reply.message_text,
  provider_timestamp:sentAt,email_message_id:sentEmailMessageId,email_in_reply_to:reply.in_reply_to,email_references:reply.references_header,
 },{onConflict:"provider_code,provider_message_id",ignoreDuplicates:true});
 if(messageInsert.error)throw new Error("The email was sent but its inbox history could not be updated. Retry the same approval to reconcile.");
 await service.from("communication_outbound_reply_events").insert({reply_id:reply.id,conversation_id:conversationId,actor_user_id:user.id,event_type:"send_succeeded",request_id:context.requestId,event_metadata:{provider_message_id:providerMessageId}});
 return successResponse({status:"sent",providerMessageId},"Your approved email reply has been sent.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-communications-email-reply",allowedMethods:["POST"]});
Deno.serve(handler);
