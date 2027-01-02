/** Staff-only retrieval of inbound email attachments into private quarantine. No file is served to a browser. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";
import { inspectQuarantineAttachment } from "../_shared/communications-attachment.ts";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
const POLICY={name:"admin-communications-attachment-quarantine",limit:8,windowSeconds:900};
function env(name:string){const value=Deno.env.get(name)?.trim();if(!value)throw new Error("Secure attachment processing is not configured.");return value;}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 let body:Record<string,unknown>;
 const declaredBodyLength=Number(request.headers.get("content-length")??"0");
 if(declaredBodyLength>4096)return badRequestResponse("Attachment review request is too large.",{requestId:context.requestId});
 try{const rawBody=await request.text();if(new TextEncoder().encode(rawBody).byteLength>4096)throw new Error();const value=JSON.parse(rawBody);if(!value||typeof value!=="object"||Array.isArray(value))throw new Error();body=value as Record<string,unknown>;}
 catch{return badRequestResponse("Enter valid attachment review details.",{requestId:context.requestId});}
 const conversationId=typeof body.conversationId==="string"?body.conversationId:"";
 const attachmentId=typeof body.attachmentId==="string"?body.attachmentId:"";
 if(!UUID.test(conversationId)||!UUID.test(attachmentId))return badRequestResponse("Select a valid conversation attachment.",{requestId:context.requestId});
 const [rolesResult,directResult]=await Promise.all([
  service.from("user_roles").select("role_key,scope_type,scope_id").eq("user_id",user.id),
  service.from("user_permissions").select("permission_key,expires_at").eq("user_id",user.id).eq("permission_key","manage_support_tickets"),
 ]);
 if(rolesResult.error||directResult.error)throw new Error("Attachment permissions could not be verified.");
 const roles=rolesResult.data??[];
 const globalAdmin=roles.some((r:{role_key:string;scope_type:string;scope_id:string})=>r.role_key==="super_admin"&&r.scope_type==="global"&&r.scope_id==="*");
 const roleKeys=[...new Set(roles.map((r:{role_key:string})=>r.role_key))];
 const rolePerms=roleKeys.length?await service.from("role_permissions").select("permission_key").in("role_key",roleKeys):{data:[],error:null};
 if(rolePerms.error)throw new Error("Attachment permissions could not be verified.");
 const manage=new Set([...(rolePerms.data??[]).map((x:{permission_key:string})=>x.permission_key),...(directResult.data??[]).filter((x:{expires_at:string|null})=>!x.expires_at||Date.parse(x.expires_at)>Date.now()).map((x:{permission_key:string})=>x.permission_key)]).has("manage_support_tickets");
 if(!globalAdmin&&!manage)return new Response(JSON.stringify({success:false,message:"You need support-management permission to quarantine attachments."}),{status:403,headers:{"content-type":"application/json","cache-control":"no-store"}});
 const conversation=await service.from("communication_conversations").select("id,channel,provider_code").eq("id",conversationId).maybeSingle();
 if(conversation.error||!conversation.data)return new Response(JSON.stringify({success:false,message:"Conversation not found."}),{status:404,headers:{"content-type":"application/json","cache-control":"no-store"}});
 if(conversation.data.channel!=="email"||conversation.data.provider_code!=="resend")return badRequestResponse("Only received Resend email attachments can be quarantined.",{requestId:context.requestId});
 if(!globalAdmin){
  const membership=await service.from("regional_support_team_members").select("team_id,member_role").eq("user_id",user.id).eq("member_status","active");
  if(membership.error)throw new Error("Your support assignment could not be verified.");
  const assignment=await service.from("communication_conversation_assignments").select("assigned_team_id,assigned_user_id").eq("conversation_id",conversationId).eq("assignment_status","active").maybeSingle();
  if(assignment.error)throw new Error("Conversation assignment could not be verified.");
  const memberships=membership.data??[];
  const assigned=assignment.data;
  if(!assigned)return new Response(JSON.stringify({success:false,message:"This conversation is outside your active assignment."}),{status:403,headers:{"content-type":"application/json","cache-control":"no-store"}});
  const teamMatch=memberships.some((m:{team_id:string;member_role:string})=>m.team_id===assigned.assigned_team_id&&(
   assigned.assigned_user_id===null||assigned.assigned_user_id===user.id||m.member_role==="team_lead"));
  if(!(assigned.assigned_user_id===user.id||teamMatch))return new Response(JSON.stringify({success:false,message:"This conversation is outside your active assignment."}),{status:403,headers:{"content-type":"application/json","cache-control":"no-store"}});
 }
 const attachment=await service.from("communication_message_attachments").select("id,message_id,provider_attachment_id,filename,content_type,byte_size,attachment_status,quarantine_path").eq("id",attachmentId).maybeSingle();
 if(attachment.error||!attachment.data)return new Response(JSON.stringify({success:false,message:"Attachment not found."}),{status:404,headers:{"content-type":"application/json","cache-control":"no-store"}});
 const attachmentRow=attachment.data;
 if(attachmentRow.attachment_status==="quarantined")return successResponse({status:"quarantined",scanStatus:"pending"},"Attachment is already stored in private quarantine.",{requestId:context.requestId,cacheControl:"no-store"});
 if(attachmentRow.attachment_status!=="metadata_only")return badRequestResponse("This attachment is not eligible for quarantine.",{requestId:context.requestId});
 const message=await service.from("communication_messages").select("provider_message_id,conversation_id").eq("id",attachmentRow.message_id).maybeSingle();
 if(message.error||!message.data||message.data.conversation_id!==conversationId)return new Response(JSON.stringify({success:false,message:"Attachment conversation does not match."}),{status:404,headers:{"content-type":"application/json","cache-control":"no-store"}});
 const emailId=String(message.data.provider_message_id);
 if(!/^[A-Za-z0-9_-]{1,100}$/.test(emailId))return badRequestResponse("The provider email reference is invalid.",{requestId:context.requestId});
 const listResponse=await fetch("https://api.resend.com/emails/receiving/"+encodeURIComponent(emailId)+"/attachments",{
  headers:{Authorization:"Bearer "+env("RESEND_RECEIVING_API_KEY"),Accept:"application/json","User-Agent":"Rewario-Support/1.0"},
  signal:AbortSignal.timeout(12000),redirect:"error",
 });
 if(!listResponse.ok)return new Response(JSON.stringify({success:false,message:"Resend attachment metadata is temporarily unavailable."}),{status:503,headers:{"content-type":"application/json","cache-control":"no-store"}});
 const listPayload=await listResponse.json();
 const rows=Array.isArray(listPayload?.data)?listPayload.data:[];
 const remote=rows.find((item:Record<string,unknown>)=>item.id===attachmentRow.provider_attachment_id);
 if(!remote||typeof remote.download_url!=="string"||typeof remote.expires_at!=="string")return badRequestResponse("The provider attachment could not be verified.",{requestId:context.requestId});
 let downloadUrl:URL;
 try{downloadUrl=new URL(remote.download_url);}catch{return badRequestResponse("The provider attachment URL is invalid.",{requestId:context.requestId});}
 if(downloadUrl.protocol!=="https:"||downloadUrl.hostname!=="cdn.resend.app"||downloadUrl.username||downloadUrl.password||Date.parse(remote.expires_at)<=Date.now())return badRequestResponse("The provider attachment URL failed security checks.",{requestId:context.requestId});
 const expectedSize=Number(remote.size);
 if(!Number.isFinite(expectedSize)||expectedSize<1||expectedSize>8*1024*1024)return badRequestResponse("This attachment exceeds Rewario's quarantine size limit.",{requestId:context.requestId});
 const fileResponse=await fetch(downloadUrl.href,{method:"GET",signal:AbortSignal.timeout(20000),redirect:"error"});
 if(!fileResponse.ok||!fileResponse.body)return new Response(JSON.stringify({success:false,message:"The attachment could not be retrieved safely."}),{status:503,headers:{"content-type":"application/json","cache-control":"no-store"}});
 const declaredLength=Number(fileResponse.headers.get("content-length")??expectedSize);
 if(declaredLength>8*1024*1024)return badRequestResponse("This attachment exceeds Rewario's quarantine size limit.",{requestId:context.requestId});
 const reader=fileResponse.body.getReader();const chunks:Uint8Array[]=[];let total=0;
 try{while(true){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>8*1024*1024){await reader.cancel();return badRequestResponse("This attachment exceeds Rewario's quarantine size limit.",{requestId:context.requestId});}chunks.push(part.value);}}catch{return new Response(JSON.stringify({success:false,message:"The attachment stream could not be read safely."}),{status:502,headers:{"content-type":"application/json","cache-control":"no-store"}});
 }
 if(total!==expectedSize)return badRequestResponse("The downloaded attachment size does not match provider metadata.",{requestId:context.requestId});
 const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const safe=await inspectQuarantineAttachment(bytes,String(remote.content_type??attachmentRow.content_type??""),String(remote.filename??attachmentRow.filename??""));
 if(!safe)return badRequestResponse("This file type or content signature is not accepted for quarantine.",{requestId:context.requestId});
 const path="email/"+conversationId+"/"+attachmentId;
 const stored=await service.storage.from("communication-quarantine").upload(path,safe.bytes,{contentType:safe.mimeType,upsert:false});
 if(stored.error&&!String(stored.error.message||"").toLowerCase().includes("already exists"))throw new Error("The attachment could not be stored in private quarantine.");
 const update=await service.from("communication_message_attachments").update({
  attachment_status:"quarantined",scan_status:"pending",quarantine_path:path,sha256_hex:safe.sha256Hex,
  byte_size:total,content_type:safe.mimeType,filename:safe.filename,quarantined_at:new Date().toISOString(),
 }).eq("id",attachmentId).eq("attachment_status","metadata_only");
 if(update.error)throw new Error("The attachment quarantine record could not be updated.");
 return successResponse({status:"quarantined",scanStatus:"pending",mimeType:safe.mimeType,size:total},"Attachment stored privately for security review. It is not available for download until a malware scanner clears it.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-communications-attachment-quarantine",allowedMethods:["POST"]});
Deno.serve(handler);
