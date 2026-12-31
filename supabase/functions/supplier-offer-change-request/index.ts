import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"supplier-offer-change-request",limit:12,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const body=await parseJsonRequest(request,4096);assertObject(body);
 if(Object.keys(body).some(k=>!["supplier_id","offer_id","changes","idempotency_key"].includes(k)))throw new ValidationError("The offer update request contains unsupported fields.");
 const supplierId=typeof body.supplier_id==="string"?body.supplier_id:"",offerId=typeof body.offer_id==="string"?body.offer_id:"",idempotencyKey=typeof body.idempotency_key==="string"?body.idempotency_key:"";
 if(!UUID.test(supplierId)||!UUID.test(offerId)||!UUID.test(idempotencyKey))throw new ValidationError("Choose a valid supplier offer and retry.");
 const changes=body.changes;
 if(!changes||typeof changes!=="object"||Array.isArray(changes)||Object.keys(changes).length===0||Object.keys(changes).some(k=>!["supplier_price_minor","stock_status","available_quantity","lead_time_days","valid_until"].includes(k)))
  throw new ValidationError("Provide at least one supported price or stock change.");
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const membership=await service.from("supplier_members").select("member_role,membership_status,can_manage_prices,can_manage_inventory").eq("supplier_id",supplierId).eq("user_id",user.id).eq("membership_status","active").maybeSingle();
 if(membership.error)throw new Error("Supplier membership could not be checked.");
 if(!membership.data)return forbiddenResponse("You do not have access to this supplier account.",{requestId:context.requestId});
 const keys=Object.keys(changes);
 const ownerManager=membership.data.member_role==="owner"||membership.data.member_role==="manager";
 if(keys.includes("supplier_price_minor")&&!ownerManager&&!membership.data.can_manage_prices)
  return forbiddenResponse("Your supplier role does not include price-management permission.",{requestId:context.requestId});
 if(keys.some(k=>k!=="supplier_price_minor")&&!ownerManager&&!membership.data.can_manage_inventory)
  return forbiddenResponse("Your supplier role does not include inventory-management permission.",{requestId:context.requestId});
 const hash=await sha256Hex(JSON.stringify({supplierId,offerId,changes,actor:user.id}));
 const {data,error}=await service.rpc("submit_supplier_offer_change_atomic",{
  p_actor_user_id:user.id,p_supplier_id:supplierId,p_offer_id:offerId,p_changes:changes,
  p_idempotency_key:idempotencyKey,p_payload_hash:hash,p_request_id:context.requestId
 });
 if(error){if(error.code==="42501")return forbiddenResponse(error.message,{requestId:context.requestId});if(["22023","23505","55000"].includes(error.code??""))return badRequestResponse(error.message,{requestId:context.requestId});throw new Error("The supplier offer update could not be submitted.");}
 return successResponse(data,"Your price or stock update has been submitted for Rewario review. Current approved values remain unchanged until approval.",{requestId:context.requestId});
},{functionName:"supplier-offer-change-request",allowedMethods:["POST"]});
Deno.serve(handler);
