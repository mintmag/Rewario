import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY = { name: "admin-support-assignment", limit: 20, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
async function hashPayload(value: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2,"0")).join("");
}
const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });
  let body: Record<string, unknown>;
  try { const value=await request.json(); if(!value||typeof value!=="object"||Array.isArray(value))throw new Error(); body=value as Record<string,unknown>; }
  catch { return badRequestResponse("Enter valid assignment details.",{requestId:context.requestId}); }
  const ticketId=typeof body.ticketId==="string"?body.ticketId:"";
  const teamId=typeof body.teamId==="string"?body.teamId:"";
  const assignedUserId=body.assignedUserId===null||body.assignedUserId===undefined?null:typeof body.assignedUserId==="string"?body.assignedUserId:"";
  const expectedUpdatedAt=typeof body.expectedUpdatedAt==="string"?body.expectedUpdatedAt:"";
  const idempotencyKey=typeof body.idempotencyKey==="string"?body.idempotencyKey:"";
  const note=body.note===undefined||body.note===null?null:typeof body.note==="string"?body.note.trim():"";
  if(!UUID.test(ticketId)||!UUID.test(teamId)||(assignedUserId!==null&&!UUID.test(assignedUserId))||
    !UUID.test(idempotencyKey)||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(expectedUpdatedAt)||
    Number.isNaN(Date.parse(expectedUpdatedAt))||(note!==null&&note.length>500)){
    return badRequestResponse("Check the selected support team, staff member and assignment note.",{requestId:context.requestId});
  }
  const canonical={ticketId,teamId,assignedUserId,expectedUpdatedAt,note};
  const result=await service.rpc("admin_support_ticket_assign_atomic",{
    p_actor_user_id:user.id,p_ticket_id:ticketId,p_expected_updated_at:expectedUpdatedAt,
    p_idempotency_key:idempotencyKey,p_payload_hash:await hashPayload(canonical),
    p_team_id:teamId,p_assigned_user_id:assignedUserId,p_assignment_note:note,p_request_id:context.requestId
  });
  if(result.error){
    const detail=(result.error.message||"").toLowerCase();
    if(detail.includes("permission")||detail.includes("team lead"))return new Response(JSON.stringify({success:false,message:"You are not authorised to make this assignment.",request_id:context.requestId}),{status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
    if(detail.includes("changed"))return new Response(JSON.stringify({success:false,message:"This case has changed. Refresh it before continuing.",request_id:context.requestId}),{status:409,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
    if(detail.includes("closed")||detail.includes("cancelled"))return new Response(JSON.stringify({success:false,message:"This case cannot be reassigned in its current status.",request_id:context.requestId}),{status:409,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
    if(detail.includes("active support team")||detail.includes("location")||detail.includes("active member"))return badRequestResponse("Choose an active team serving this location and an active member of that team.",{requestId:context.requestId});
    throw new Error("The support assignment could not be completed.");
  }
  return successResponse(result.data,"Support case assignment updated.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-support-assignment",allowedMethods:["POST"]});
Deno.serve(handler);
