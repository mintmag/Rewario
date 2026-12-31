/** Staff-only conversation assignment API. The database RPC enforces team-lead and Super Admin boundaries atomically. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY = { name: "admin-communications-assignment", limit: 20, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });
  const [rolesResult, directResult] = await Promise.all([
    service.from("user_roles").select("role_key,scope_type,scope_id").eq("user_id",user.id),
    service.from("user_permissions").select("permission_key,expires_at").eq("user_id",user.id)
      .in("permission_key",["view_support_tickets","manage_support_tickets"]),
  ]);
  if (rolesResult.error || directResult.error) throw new Error("Communications permissions could not be verified.");
  const roles=rolesResult.data??[];
  const globalAdmin=roles.some((r:{role_key:string;scope_type:string;scope_id:string})=>r.role_key==="super_admin"&&r.scope_type==="global"&&r.scope_id==="*");
  const roleKeys=[...new Set(roles.map((r:{role_key:string})=>r.role_key))];
  const rolePermissions=roleKeys.length?await service.from("role_permissions").select("permission_key").in("role_key",roleKeys):{data:[],error:null};
  if(rolePermissions.error)throw new Error("Communications permissions could not be verified.");
  const allowed=new Set([
    ...(rolePermissions.data??[]).map((p:{permission_key:string})=>p.permission_key),
    ...(directResult.data??[]).filter((p:{expires_at:string|null})=>!p.expires_at||Date.parse(p.expires_at)>Date.now()).map((p:{permission_key:string})=>p.permission_key),
  ]);
  if(!globalAdmin&&!allowed.has("manage_support_tickets")&&!allowed.has("view_support_tickets")){
    return new Response(JSON.stringify({success:false,message:"You are not authorised to route communications."}),{status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
  }
  let body:Record<string,unknown>;
  try{const value=await request.json();if(!value||typeof value!=="object"||Array.isArray(value))throw new Error();body=value as Record<string,unknown>;}
  catch{return badRequestResponse("Enter valid conversation assignment details.",{requestId:context.requestId});}
  const conversationId=typeof body.conversationId==="string"?body.conversationId:"";
  const teamId=typeof body.teamId==="string"?body.teamId:"";
  const assignedUserId=body.assignedUserId===null||body.assignedUserId===undefined?null:typeof body.assignedUserId==="string"?body.assignedUserId:"";
  const note=body.note===null||body.note===undefined?null:typeof body.note==="string"?body.note.trim():"";
  if(!UUID.test(conversationId)||!UUID.test(teamId)||(assignedUserId!==null&&!UUID.test(assignedUserId))||(note!==null&&note.length>500)){
    return badRequestResponse("Check the selected team, staff member and handover note.",{requestId:context.requestId});
  }
  const result=await service.rpc("admin_communication_conversation_assign_atomic",{
    p_actor_user_id:user.id,p_conversation_id:conversationId,p_team_id:teamId,
    p_assigned_user_id:assignedUserId,p_assignment_note:note,p_request_id:context.requestId,
  });
  if(result.error){
    const message=(result.error.message||"").toLowerCase();
    if(message.includes("only a global super admin")||message.includes("team leads may"))return new Response(JSON.stringify({success:false,message:"Only a global Super Admin can initially route a conversation or move it to another team. Assigned team leads may manage routing within their own team.",request_id:context.requestId}),{status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
    if(message.includes("active member")||message.includes("active support team")||message.includes("location"))return badRequestResponse("Choose an active team and, if selected, an active member serving the case location.",{requestId:context.requestId});
    if(message.includes("conversation not found"))return new Response(JSON.stringify({success:false,message:"This conversation is no longer available.",request_id:context.requestId}),{status:404,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
    throw new Error("The conversation assignment could not be completed.");
  }
  return successResponse(result.data,"Conversation routed to the selected support team.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-communications-assignment",allowedMethods:["POST"]});
Deno.serve(handler);
