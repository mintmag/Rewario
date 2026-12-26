import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"supplier-portal-access",limit:30,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN=/^[A-Za-z0-9_-]{40,64}$/;
async function readBody(request:Request):Promise<Record<string,unknown>|null>{
 if(!request.body)return null;const reader=request.body.getReader(),chunks:Uint8Array[]=[];let total=0;
 try{while(true){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>2048){await reader.cancel();return null;}chunks.push(part.value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 try{const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;}catch{return null;}
}
async function sha256(value:string):Promise<string>{const bytes=new TextEncoder().encode(value),input=new ArrayBuffer(bytes.byteLength);new Uint8Array(input).set(bytes);const digest=await crypto.subtle.digest("SHA-256",input);return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request)),service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 if(request.method==="POST"){
  const value=await readBody(request),token=typeof value?.invitationToken==="string"?value.invitationToken.trim():"";
  if(!TOKEN.test(token))return badRequestResponse("Enter the secure supplier invitation token.",{requestId:context.requestId});
  const result=await service.rpc("accept_supplier_member_invitation_atomic",{p_user_id:user.id,p_token_hash:await sha256(token),p_request_id:context.requestId});
  if(result.error){if(result.error.code==="22023")return badRequestResponse("This invitation is invalid, expired, revoked or does not match the verified email on your signed-in account.",{requestId:context.requestId});if(result.error.code==="23505")return conflictResponse("This account already has a supplier membership or the supplier already has an owner.",{requestId:context.requestId});throw new Error("The supplier invitation could not be accepted.");}
  const record=Array.isArray(result.data)?result.data[0]:result.data;if(!record?.membership_id||!record?.supplier_id)throw new Error("The supplier invitation response was invalid.");
  return successResponse({membership:{id:record.membership_id,supplierId:record.supplier_id,role:record.member_role,status:record.membership_status},created:record.created===true},record.created?"Supplier invitation accepted. Your supplier portal access is active.":"This invitation was already accepted by your account.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 const requestedSupplierId=new URL(request.url).searchParams.get("supplierId")??"";
 if(requestedSupplierId&&!UUID.test(requestedSupplierId))return badRequestResponse("The supplier selection is invalid.",{requestId:context.requestId});
 let query=service.from("supplier_members").select("id,supplier_id,member_role,membership_status,can_manage_products,can_manage_inventory,can_manage_prices,can_manage_staff,joined_at").eq("user_id",user.id).eq("membership_status","active").order("joined_at",{ascending:false}).limit(50);
 if(requestedSupplierId)query=query.eq("supplier_id",requestedSupplierId);
 const membershipsResult=await query;if(membershipsResult.error)throw new Error("Your supplier portal memberships could not be loaded.");
 const memberships=membershipsResult.data??[],supplierIds=memberships.map(x=>x.supplier_id);
 let suppliers:Record<string,unknown>[]=[];
 if(supplierIds.length){const result=await service.from("suppliers").select("id,supplier_reference,legal_business_name,trading_name,verification_status,verification_level,agreement_status,supplier_status,country_code").in("id",supplierIds).limit(50);if(result.error)throw new Error("Your supplier account details could not be loaded.");suppliers=result.data??[];}
 if(!requestedSupplierId)return successResponse({memberships,suppliers},"Your supplier portal accounts loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 const membership=memberships.find(x=>x.supplier_id===requestedSupplierId),supplier=suppliers.find(x=>x.id===requestedSupplierId);
 if(!membership||!supplier)return badRequestResponse("You do not have active access to this supplier account.",{requestId:context.requestId});
 if(supplier.supplier_status!=="active"||supplier.verification_status!=="verified"||supplier.verification_level==="pilot_basic"||supplier.agreement_status!=="signed")return badRequestResponse("This supplier account is not currently eligible for portal operations. Contact Rewario.",{requestId:context.requestId});
 return successResponse({supplier,membership,capabilities:{manageTeam:membership.can_manage_staff===true,manageProducts:membership.can_manage_products===true,manageInventory:membership.can_manage_inventory===true,managePrices:membership.can_manage_prices===true,submitOffers:true,approveOrActivate:false}},"Supplier portal workspace loaded.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"supplier-portal-access",allowedMethods:["GET","POST"]});
Deno.serve(handler);
