import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY={name:"admin-support-escalation",limit:10,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
async function hashPayload(value:unknown){
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)));
 return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 let body:Record<string,unknown>;
 try{const value=await request.json();if(!value||typeof value!=="object"||Array.isArray(value))throw new Error();body=value as Record<string,unknown>;}
 catch{return badRequestResponse("Enter valid escalation details.",{requestId:context.requestId});}
 const ticketId=typeof body.ticketId==="string"?body.ticketId:"";
 const expectedUpdatedAt=typeof body.expectedUpdatedAt==="string"?body.expectedUpdatedAt:"";
 const idempotencyKey=typeof body.idempotencyKey==="string"?body.idempotencyKey:"";
 const reason=typeof body.reason==="string"?body.reason.trim():"";
 if(!UUID.test(ticketId)||!UUID.test(idempotencyKey)||
   !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(expectedUpdatedAt)||
   Number.isNaN(Date.parse(expectedUpdatedAt))||reason.length<5||reason.length>1000){
  return badRequestResponse("Provide a valid case, current version and escalation reason.",{requestId:context.requestId});
 }
 const canonical={ticketId,expectedUpdatedAt,reason};
 const result=await service.rpc("admin_support_ticket_escalate_atomic",{
  p_actor_user_id:user.id,p_ticket_id:ticketId,p_expected_updated_at:expectedUpdatedAt,
  p_idempotency_key:idempotencyKey,p_payload_hash:await hashPayload(canonical),
  p_escalation_reason:reason,p_request_id:context.requestId
 });
 if(result.error){
  const detail=(result.error.message||"").toLowerCase();
  if(detail.includes("not authorised"))return new Response(JSON.stringify({success:false,message:"You are not authorised to escalate this case.",request_id:context.requestId}),{status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
  if(detail.includes("changed")||detail.includes("resolved")||detail.includes("closed")||detail.includes("cancelled"))return new Response(JSON.stringify({success:false,message:"This case changed or is not eligible for escalation. Refresh the case and try again.",request_id:context.requestId}),{status:409,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
  if(detail.includes("no active escalation rule")||detail.includes("destination team")||detail.includes("location"))return badRequestResponse("No eligible escalation route is available for this case yet.",{requestId:context.requestId});
  throw new Error("The support case could not be escalated.");
 }
 return successResponse(result.data,"Support case escalated.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-support-escalation",allowedMethods:["POST"]});
Deno.serve(handler);
