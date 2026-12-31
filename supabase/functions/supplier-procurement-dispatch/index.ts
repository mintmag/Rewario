/**
 * Supplier portal: register dispatch for an acknowledged Rewario procurement order.
 * Supplier tenant, role, commercial state and order transitions are revalidated atomically in SQL.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"supplier-procurement-dispatch",limit:8,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
async function hashPayload(value:unknown):Promise<string>{
 const bytes=new TextEncoder().encode(JSON.stringify(value));
 const digest=await crypto.subtle.digest("SHA-256",bytes);
 return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const body=await parseJsonRequest(request,4096);assertObject(body);
 const allowed=["supplierId","orderId","expectedUpdatedAt","idempotencyKey","carrierName","trackingReference","estimatedArrivalAt","notes"];
 if(Object.keys(body).some(k=>!allowed.includes(k)))throw new ValidationError("The dispatch request contains unsupported fields.");
 const supplierId=typeof body.supplierId==="string"?body.supplierId:"";
 const orderId=typeof body.orderId==="string"?body.orderId:"";
 const expectedUpdatedAt=typeof body.expectedUpdatedAt==="string"?body.expectedUpdatedAt:"";
 const idempotencyKey=typeof body.idempotencyKey==="string"?body.idempotencyKey:"";
 const carrierName=typeof body.carrierName==="string"?body.carrierName.trim():"";
 const trackingReference=typeof body.trackingReference==="string"?body.trackingReference.trim():"";
 const estimatedArrivalAt=typeof body.estimatedArrivalAt==="string"?body.estimatedArrivalAt:"";
 const notes=body.notes===undefined||body.notes===null?null:typeof body.notes==="string"?body.notes.trim():"";
 if(!UUID.test(supplierId)||!UUID.test(orderId)||!UUID.test(idempotencyKey)||
    !DATE.test(expectedUpdatedAt)||Number.isNaN(Date.parse(expectedUpdatedAt))||
    carrierName.length<2||carrierName.length>100||trackingReference.length<3||trackingReference.length>120||
    !DATE.test(estimatedArrivalAt)||Number.isNaN(Date.parse(estimatedArrivalAt))||
    (notes!==null&&notes.length>500)){
  throw new ValidationError("Check the carrier, tracking reference and estimated arrival details.");
 }
 const canonical={supplierId,orderId,expectedUpdatedAt,carrierName,trackingReference,estimatedArrivalAt,notes};
 const result=await service.rpc("dispatch_supplier_procurement_order_atomic",{
  p_actor_user_id:user.id,p_supplier_id:supplierId,p_order_id:orderId,
  p_expected_updated_at:expectedUpdatedAt,p_idempotency_key:idempotencyKey,
  p_payload_hash:await hashPayload(canonical),p_carrier_name:carrierName,
  p_tracking_reference:trackingReference,p_estimated_arrival_at:estimatedArrivalAt,
  p_notes:notes,p_request_id:context.requestId,
 });
 if(result.error){
  const code=(result.error as {code?:string}).code;
  if(code==="42501")return badRequestResponse("Your supplier role or account status does not permit dispatch.",{requestId:context.requestId});
  if(code==="P0002")return badRequestResponse("This purchase order was not found for your supplier account.",{requestId:context.requestId});
  if(code==="40001")return conflictResponse("This purchase order has changed. Refresh it before dispatching.",{requestId:context.requestId});
  if(code==="55000")return conflictResponse("This order is not ready for dispatch. Confirm the acknowledged quantities and current status.",{requestId:context.requestId});
  if(code==="23505")return conflictResponse("This dispatch request conflicts with a previous operation. Refresh the order before retrying.",{requestId:context.requestId});
  if(code==="22023")return badRequestResponse("The dispatch details are invalid or the estimated arrival date is outside the permitted window.",{requestId:context.requestId});
  throw new Error("The supplier dispatch could not be registered.");
 }
 return successResponse(result.data,"Your dispatch has been recorded. Rewario will confirm receipt and inspection.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"supplier-procurement-dispatch",allowedMethods:["POST"]});
Deno.serve(handler);
