/** Explicitly approved, assignment-scoped Meta WhatsApp support template reply. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";
import { createMetaWhatsAppAdapter } from "../_shared/notification-providers/meta-whatsapp.ts";
import { evaluateCommunicationDelivery } from "../_shared/communication-channel-consent.ts";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
const POLICY={name:"admin-communications-whatsapp-reply",limit:8,windowSeconds:900};
const MAX_SERVICE_WINDOW_MS=24*60*60*1000;
function env(name:string){const value=Deno.env.get(name)?.trim();if(!value)throw new Error("WhatsApp support replies are not configured.");return value;}
function json(status:number,message:string){return new Response(JSON.stringify({success:false,message}),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});}
async function fingerprint(value:unknown){const bytes=new TextEncoder().encode(JSON.stringify(value));const digest=await crypto.subtle.digest("SHA-256",bytes);return Array.from(new Uint8Array(digest)).map(v=>v.toString(16).padStart(2,"0")).join("");}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 let body:Record<string,unknown>;
 try{const raw=await request.text();if(new TextEncoder().encode(raw).byteLength>16384)throw new Error();const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error();body=parsed as Record<string,unknown>;}
 catch{return badRequestResponse("Enter a valid WhatsApp reply request.",{requestId:context.requestId});}
 const conversationId=typeof body.conversationId==="string"?body.conversationId:"";
 const templateKey=typeof body.templateKey==="string"?body.templateKey:"";
 const idempotencyKey=typeof body.idempotencyKey==="string"?body.idempotencyKey:"";
 const params=Array.isArray(body.bodyParameters)?body.bodyParameters:[];
 if(!UUID.test(conversationId)||!UUID.test(idempotencyKey)||!/^[a-z0-9_]{2,64}$/.test(templateKey)||params.length>20||
    params.some(p=>typeof p!=="string"||p.length>1024||p.trim().length===0)){
  return badRequestResponse("Check the approved template and its text fields.",{requestId:context.requestId});
 }
 let templates:Record<string,{name:string;languageCode:string;parameterCount:number}>;
 try{const raw=env("META_WHATSAPP_SUPPORT_TEMPLATES");const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error();templates=parsed;}
 catch{return json(503,"Approved WhatsApp support templates are not configured.");}
 const template=templates[templateKey];
 if(!template||typeof template.name!=="string"||typeof template.languageCode!=="string"||
    !Number.isInteger(template.parameterCount)||template.parameterCount!==params.length||
    !/^[a-z0-9_]{2,128}$/.test(template.name)||!/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(template.languageCode)){
  return badRequestResponse("This template is not on Rewario's approved support-template list, or its fields do not match.",{requestId:context.requestId});
 }
 const [rolesResult,directResult]=await Promise.all([
  service.from("user_roles").select("role_key,scope_type,scope_id").eq("user_id",user.id),
  service.from("user_permissions").select("permission_key,expires_at").eq("user_id",user.id).eq("permission_key","manage_support_tickets"),
 ]);
 if(rolesResult.error||directResult.error)throw new Error("WhatsApp reply permissions could not be verified.");
 const roles=rolesResult.data??[];
 const globalAdmin=roles.some((r:{role_key:string;scope_type:string;scope_id:string})=>r.role_key==="super_admin"&&r.scope_type==="global"&&r.scope_id==="*");
 const roleKeys=[...new Set(roles.map((r:{role_key:string})=>r.role_key))];
 const rolePerms=roleKeys.length?await service.from("role_permissions").select("permission_key").in("role_key",roleKeys):{data:[],error:null};
 if(rolePerms.error)throw new Error("WhatsApp reply permissions could not be verified.");
 const permissionKeys=new Set([...(rolePerms.data??[]).map((r:{permission_key:string})=>r.permission_key),
  ...(directResult.data??[]).filter((r:{expires_at:string|null})=>!r.expires_at||Date.parse(r.expires_at)>Date.now()).map((r:{permission_key:string})=>r.permission_key)]);
 if(!globalAdmin&&!permissionKeys.has("manage_support_tickets"))return json(403,"You need support-management permission to send customer WhatsApp replies.");
 const conversation=await service.from("communication_conversations")
  .select("id,channel,provider_code,provider_account_id,external_contact_id").eq("id",conversationId).maybeSingle();
 if(conversation.error||!conversation.data)return json(404,"Conversation not found.");
 const c=conversation.data;
 if(c.channel!=="whatsapp"||c.provider_code!=="meta_whatsapp"||typeof c.external_contact_id!=="string"||!/^[0-9]{7,20}$/.test(c.external_contact_id)||c.provider_account_id!==env("META_WHATSAPP_PHONE_NUMBER_ID")){
  return badRequestResponse("Only verified Meta WhatsApp conversations can receive WhatsApp replies.",{requestId:context.requestId});
 }
 const consent=await evaluateCommunicationDelivery(service,{channel:"whatsapp",purpose:"support",providerCode:"meta_whatsapp",
  providerAccountId:c.provider_account_id,externalContactId:c.external_contact_id});
 if(!consent.allowed){
  if(consent.reason==="lookup_failed")throw new Error("The customer's WhatsApp messaging preference could not be verified.");
  return json(409,consent.reason==="opted_out"?"This customer has opted out of WhatsApp support messages. No WhatsApp reply can be sent unless the customer explicitly sends START or UNSTOP.":"The customer's WhatsApp support preference is not valid for delivery.");
 }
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
 const latest=await service.from("communication_messages").select("provider_timestamp")
  .eq("conversation_id",conversationId).eq("direction","inbound").eq("channel","whatsapp")
  .order("provider_timestamp",{ascending:false}).limit(1).maybeSingle();
 if(latest.error||!latest.data||!latest.data.provider_timestamp)return badRequestResponse("A recent customer WhatsApp message is required before a support reply can be sent.",{requestId:context.requestId});
 const inboundAt=Date.parse(latest.data.provider_timestamp);
 if(!Number.isFinite(inboundAt)||Date.now()-inboundAt<0||Date.now()-inboundAt>MAX_SERVICE_WINDOW_MS)
  return json(409,"The customer's 24-hour WhatsApp service window has expired. Do not send from this support composer.");
 const payload={conversationId,recipient:c.external_contact_id,templateKey,templateName:template.name,languageCode:template.languageCode,bodyParameters:params};
 const digest=await fingerprint(payload);
 let replyRow:{id:string;payload_fingerprint:string;reply_status:string;provider_message_id:string|null};
 const existing=await service.from("communication_outbound_whatsapp_replies").select("*").eq("idempotency_key",idempotencyKey).maybeSingle();
 if(existing.error)throw new Error("The WhatsApp send record could not be checked.");
 if(existing.data){
  if(existing.data.payload_fingerprint!==digest)return json(409,"This send reference is already bound to different reply content.");
  if(["accepted","sent","delivered","read"].includes(existing.data.reply_status))return successResponse({status:existing.data.reply_status,providerMessageId:existing.data.provider_message_id},"This approved WhatsApp reply was already accepted.",{requestId:context.requestId,cacheControl:"no-store"});
  if(["sending","unknown"].includes(existing.data.reply_status))return json(409,"The provider outcome is uncertain. Do not create a new send; wait for the delivery callback or investigate the provider record.");
  if(existing.data.reply_status==="failed")return json(409,"This approved send failed. Create a new approval after reviewing the failure.");
  replyRow=existing.data;
 }else{
  const inserted=await service.from("communication_outbound_whatsapp_replies").insert({
   conversation_id:conversationId,created_by:user.id,approved_by:user.id,recipient_wa_id:c.external_contact_id,
   template_key:templateKey,template_name:template.name,language_code:template.languageCode,body_parameters:params,
   idempotency_key:idempotencyKey,payload_fingerprint:digest,reply_status:"approved",
  }).select("*").single();
  if(inserted.error||!inserted.data)throw new Error("The WhatsApp approval record could not be saved.");
  replyRow=inserted.data;
  const audit=await service.from("communication_outbound_whatsapp_events").insert({reply_id:inserted.data.id,conversation_id:conversationId,actor_user_id:user.id,event_type:"approved",request_id:context.requestId,event_metadata:{template_key:templateKey}});
  if(audit.error)throw new Error("The WhatsApp approval audit could not be recorded.");
 }
 const row=replyRow;
 const claimed=await service.from("communication_outbound_whatsapp_replies").update({reply_status:"sending",updated_at:new Date().toISOString()})
  .eq("id",row.id).eq("reply_status","approved").select("id").maybeSingle();
 if(claimed.error||!claimed.data)return json(409,"This WhatsApp approval is already being processed.");
 const started=await service.from("communication_outbound_whatsapp_events").insert({reply_id:row.id,conversation_id:conversationId,actor_user_id:user.id,event_type:"send_started",request_id:context.requestId,event_metadata:{}});
 if(started.error)throw new Error("The WhatsApp send audit could not be recorded; no message was sent.");
 const adapter=createMetaWhatsAppAdapter({
  accessToken:env("META_WHATSAPP_ACCESS_TOKEN"),phoneNumberId:env("META_WHATSAPP_PHONE_NUMBER_ID"),
  graphApiVersion:env("META_WHATSAPP_GRAPH_API_VERSION"),
 });
 try{
  const sent=await adapter.sendTemplate({to:"+"+c.external_contact_id,templateName:template.name,languageCode:template.languageCode,
   bodyParameters:params.map(text=>({type:"text" as const,text}))});
  const now=new Date().toISOString();
  const saved=await service.from("communication_outbound_whatsapp_replies").update({reply_status:"accepted",provider_message_id:sent.providerMessageId,accepted_at:now,updated_at:now})
   .eq("id",row.id).eq("reply_status","sending");
  if(saved.error)throw Object.assign(new Error("Meta accepted the message, but Rewario could not save its provider reference. Reconcile before retrying."),{outcomeUnknown:true,code:"PERSISTENCE_OUTCOME_UNKNOWN"});
  const msg=await service.from("communication_messages").upsert({
   conversation_id:conversationId,channel:"whatsapp",provider_code:"meta_whatsapp",provider_message_id:sent.providerMessageId,
   direction:"outbound",message_type:"text",message_text:"[Approved WhatsApp support template: "+templateKey+"]",
   provider_timestamp:now,media_metadata:{template_key:templateKey,template_name:template.name},
  },{onConflict:"provider_code,provider_message_id",ignoreDuplicates:true});
  if(msg.error)throw Object.assign(new Error("Meta accepted the message but inbox history could not be updated. Reconcile before retrying."),{outcomeUnknown:true,code:"INBOX_PERSISTENCE_UNKNOWN"});
  const audit=await service.from("communication_outbound_whatsapp_events").insert({reply_id:row.id,conversation_id:conversationId,actor_user_id:user.id,event_type:"send_accepted",request_id:context.requestId,event_metadata:{provider_message_id:sent.providerMessageId}});
  if(audit.error)throw Object.assign(new Error("Meta accepted the message but its audit record could not be completed."),{outcomeUnknown:true,code:"AUDIT_PERSISTENCE_UNKNOWN"});
  return successResponse({status:"accepted",providerMessageId:sent.providerMessageId},"Your approved WhatsApp template reply has been accepted by Meta. Delivery status will update when Meta calls back.",{requestId:context.requestId,cacheControl:"no-store"});
 }catch(error){
  const uncertain=!!(error&&typeof error==="object"&&(error as {outcomeUnknown?:boolean}).outcomeUnknown);
  const code=error&&typeof error==="object"&&typeof (error as {code?:unknown}).code==="string"?(error as {code:string}).code:"provider_error";
  const status=uncertain?"unknown":"failed";
  await service.from("communication_outbound_whatsapp_replies").update({reply_status:status,provider_error_code:code.slice(0,80),updated_at:new Date().toISOString()}).eq("id",row.id).eq("reply_status","sending");
  await service.from("communication_outbound_whatsapp_events").insert({reply_id:row.id,conversation_id:conversationId,actor_user_id:user.id,event_type:uncertain?"send_uncertain":"send_failed",request_id:context.requestId,event_metadata:{provider_error_code:code}});
  return json(uncertain?503:502,uncertain?"Meta's response is uncertain. Rewario will not retry automatically; reconcile the provider callback before taking another action.":"Meta did not accept the WhatsApp reply. Review the template and provider configuration before creating a new approval.");
 }
},{functionName:"admin-communications-whatsapp-reply",allowedMethods:["POST"]});
Deno.serve(handler);
