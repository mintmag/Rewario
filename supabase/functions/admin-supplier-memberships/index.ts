import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-supplier-memberships", limit: 24, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROLES = new Set(["owner","manager","catalogue_manager","inventory_manager","staff"]);
async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const reader=request.body.getReader(), chunks:Uint8Array[]=[]; let total=0;
  try { while(true){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>4096){await reader.cancel();return null;}chunks.push(part.value);} }
  finally { reader.releaseLock(); }
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  try { const parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed as Record<string,unknown>:null; } catch { return null; }
}
async function sha256(value:string):Promise<string>{const bytes=new TextEncoder().encode(value),input=new ArrayBuffer(bytes.byteLength);new Uint8Array(input).set(bytes);const digest=await crypto.subtle.digest("SHA-256",input);return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
function randomToken():string{const bytes=crypto.getRandomValues(new Uint8Array(32));return btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");}

const handler=createEdgeHandler(async(request,context)=>{
 const userClient=createSupabaseUserClient(request),user=await requireAuthenticatedUser(request,userClient),service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const authorization=await getUserAuthorization(user.id,service,{scopeType:"global",scopeId:"*"});
 const isRewarioAdmin=authorization.isSuperAdmin||authorization.permissions.includes("manage_supplier_memberships");
 if(request.method==="GET"){
  const supplierId=new URL(request.url).searchParams.get("supplierId")??"";
  if(!UUID.test(supplierId))return badRequestResponse("A valid supplier ID is required.",{requestId:context.requestId});
  let actorRole:string|null=null;
  if(!isRewarioAdmin){
   const member=await service.from("supplier_members").select("member_role,can_manage_staff").eq("supplier_id",supplierId).eq("user_id",user.id).eq("membership_status","active").maybeSingle();
   if(member.error)throw new Error("Supplier team access could not be checked.");
   if(!member.data||!["owner","manager"].includes(member.data.member_role)||member.data.can_manage_staff!==true)return forbiddenResponse("You do not have permission to view this supplier team.",{requestId:context.requestId});
   actorRole=member.data.member_role;
  }
  const [members,invitations]=await Promise.all([
   service.from("supplier_members").select("id,user_id,member_email,member_role,membership_status,can_manage_products,can_manage_inventory,can_manage_prices,can_manage_staff,joined_at,created_at,updated_at").eq("supplier_id",supplierId).order("created_at",{ascending:true}).limit(200),
   service.from("supplier_member_invitations").select("id,invitation_reference,target_email,member_role,invitation_status,invited_by_user_id,accepted_at,expires_at,created_at").eq("supplier_id",supplierId).order("created_at",{ascending:false}).limit(200)
  ]);
  if(members.error||invitations.error)throw new Error("Supplier team records could not be loaded.");
  const inviteRows=(invitations.data??[]).map(item=>({...item,invitation_status:item.invitation_status==="pending"&&Date.parse(item.expires_at)<=Date.now()?"expired":item.invitation_status}));
  return successResponse({supplierId,memberships:members.data??[],invitations:inviteRows,capabilities:{invite:isRewarioAdmin||actorRole==="owner"||actorRole==="manager",revoke:isRewarioAdmin||actorRole==="owner"||actorRole==="manager",canInviteOwner:isRewarioAdmin}}, "Supplier team register loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 const value=await readBody(request);
 if(!value||typeof value.action!=="string")return badRequestResponse("A valid supplier team action is required.",{requestId:context.requestId});
 if(value.action==="create_invitation"){
  const supplierId=typeof value.supplierId==="string"?value.supplierId:"",email=typeof value.email==="string"?value.email.trim().toLowerCase():"",role=typeof value.role==="string"?value.role:"";
  if(!UUID.test(supplierId)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||!ROLES.has(role))return badRequestResponse("Enter a valid email, supplier and team role.",{requestId:context.requestId});
  if(isRewarioAdmin&&role!=="owner")return badRequestResponse("Rewario staff may issue only the initial supplier owner invitation.",{requestId:context.requestId});
  const token=randomToken();
  const result=await service.rpc("create_supplier_member_invitation_atomic",{
   p_actor_user_id:user.id,p_supplier_id:supplierId,p_target_email:email,p_target_role:role,p_token_hash:await sha256(token),
   p_expires_at:new Date(Date.now()+72*60*60*1000).toISOString(),p_is_rewario_admin:isRewarioAdmin,
   p_can_manage_products:value.canManageProducts===true,p_can_manage_inventory:value.canManageInventory===true,
   p_can_manage_prices:value.canManagePrices===true,p_can_manage_staff:value.canManageStaff===true,p_request_id:context.requestId
  });
  if(result.error){if(result.error.code==="22023")return badRequestResponse("The supplier is not eligible or the invitation details are invalid.",{requestId:context.requestId});if(result.error.code==="23505")return conflictResponse("A pending invitation already exists for this email, or an owner invitation conflicts with an existing owner.",{requestId:context.requestId});if(result.error.code==="42501")return forbiddenResponse("You are not authorised to invite this supplier role.",{requestId:context.requestId});throw new Error("The supplier invitation could not be created.");}
  const record=Array.isArray(result.data)?result.data[0]:result.data;if(!record?.invitation_id)throw new Error("The supplier invitation response was invalid.");
  return successResponse({invitation:{id:record.invitation_id,reference:record.invitation_reference,email:record.target_email,role:record.member_role,expiresAt:record.expires_at},invitationToken:token,delivery:"Copy the token now and send it through a verified private channel. The invited person signs in and accepts it at /supplier-portal/accept.html. Rewario has not sent an email."},"Supplier invitation created. Copy the token now; it will not be shown again.",{requestId:context.requestId,cacheControl:"no-store",status:201});
 }
 if(value.action==="revoke_invitation"){
  const invitationId=typeof value.invitationId==="string"?value.invitationId:"";if(!UUID.test(invitationId))return badRequestResponse("A valid invitation ID is required.",{requestId:context.requestId});
  const invitation=await service.from("supplier_member_invitations").select("id,supplier_id").eq("id",invitationId).maybeSingle();
  if(invitation.error)throw new Error("The supplier invitation could not be located.");if(!invitation.data)return badRequestResponse("The invitation was not found.",{requestId:context.requestId});
  const result=await service.rpc("revoke_supplier_member_invitation_atomic",{p_actor_user_id:user.id,p_invitation_id:invitationId,p_is_rewario_admin:isRewarioAdmin,p_request_id:context.requestId});
  if(result.error){if(result.error.code==="22023")return badRequestResponse("Only a pending invitation can be revoked.",{requestId:context.requestId});if(result.error.code==="42501")return forbiddenResponse("You are not authorised to revoke this invitation.",{requestId:context.requestId});throw new Error("The supplier invitation could not be revoked.");}
  return successResponse({invitation:Array.isArray(result.data)?result.data[0]:result.data},"Supplier invitation revoked.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 return badRequestResponse("Unsupported supplier team action.",{requestId:context.requestId});
},{functionName:"admin-supplier-memberships",allowedMethods:["GET","POST"]});
Deno.serve(handler);
