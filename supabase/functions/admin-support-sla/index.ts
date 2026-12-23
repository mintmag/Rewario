import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-support-sla", limit: 30, windowSeconds: 900 };
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE=/^[a-f0-9]{64}$/;
const CATEGORIES=["account","payments","digital_gifts","physical_surprises","marketplace","delivery","rewards","referrals","travel","mobility","merchant","partner","technical","complaint","suggestion","other"];
const PRIORITIES=["low","normal","high","urgent","critical"];
const CLOCK_MODES=["calendar_minutes","business_minutes"];
async function hashPayload(value:unknown){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)));return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");}
const forbidden=(requestId:string)=>new Response(JSON.stringify({success:false,message:"Only the global Super Admin can manage support SLA policies.",request_id:requestId}),{status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const roles=await service.from("user_roles").select("role_key,scope_type,scope_id").eq("user_id",user.id);
 if(roles.error)throw new Error("Support SLA permissions could not be verified.");
 const isSuperAdmin=(roles.data??[]).some((r:{role_key:string;scope_type:string;scope_id:string})=>r.role_key==="super_admin"&&r.scope_type==="global"&&r.scope_id==="*");
 if(!isSuperAdmin)return forbidden(context.requestId);

 if(request.method==="GET"){
  const result=await service.from("support_sla_policies").select("id,policy_code,policy_name,country_code,state_code,city_code,ticket_category,minimum_priority,first_response_minutes,resolution_minutes,sla_clock_mode,is_active,created_at,updated_at").order("updated_at",{ascending:false}).limit(200);
  if(result.error)throw new Error("Support SLA policies could not be loaded.");
  const warnings=await service.from("support_sla_warning_policies").select("event_type,is_enabled,threshold_minutes,notify_assigned_staff,notify_team_leads,notify_global_super_admins,updated_at").order("event_type");
  if(warnings.error)throw new Error("Support SLA warning policies could not be loaded.");
  return successResponse({policies:result.data??[],warningPolicies:warnings.data??[]},"Support SLA policies loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }

 let body:Record<string,unknown>;
 try{const value=await request.json();if(!value||typeof value!=="object"||Array.isArray(value))throw new Error();body=value as Record<string,unknown>;}
 catch{return badRequestResponse("Enter valid support SLA policy details.",{requestId:context.requestId});}
 const action=body.action==="deactivate"?"deactivate":body.action==="save"?"save":body.action==="sweep"?"sweep":body.action==="warning-policy-save"?"warning-policy-save":body.action==="warning-sweep"?"warning-sweep":"";
 const policyId=body.policyId===null||body.policyId===undefined?null:typeof body.policyId==="string"?body.policyId:"";
 const policyCode=typeof body.policyCode==="string"?body.policyCode.trim().toLowerCase():"";
 const policyName=typeof body.policyName==="string"?body.policyName.trim():"";
 const countryCode=body.countryCode===null||body.countryCode===""?null:typeof body.countryCode==="string"?body.countryCode.trim().toUpperCase():"";
 const stateCode=body.stateCode===null||body.stateCode===""?null:typeof body.stateCode==="string"?body.stateCode.trim():"";
 const cityCode=body.cityCode===null||body.cityCode===""?null:typeof body.cityCode==="string"?body.cityCode.trim():"";
 const category=body.ticketCategory===null||body.ticketCategory===""?null:typeof body.ticketCategory==="string"?body.ticketCategory:"";
 const priority=body.minimumPriority===null||body.minimumPriority===""?null:typeof body.minimumPriority==="string"?body.minimumPriority:"";
 const first=body.firstResponseMinutes===null||body.firstResponseMinutes===undefined?null:Number(body.firstResponseMinutes);
 const resolution=body.resolutionMinutes===null||body.resolutionMinutes===undefined?null:Number(body.resolutionMinutes);
 const active=body.isActive===true;
 const clockMode=body.slaClockMode===undefined?"calendar_minutes":typeof body.slaClockMode==="string"?body.slaClockMode:"";
 const idempotencyKey=typeof body.idempotencyKey==="string"?body.idempotencyKey:"";
 if(action==="warning-sweep"){
  const result=await service.rpc("admin_support_sla_warning_sweep_atomic",{p_actor_user_id:user.id,p_request_id:context.requestId});
  if(result.error)throw new Error("The support SLA warning check could not be completed.");
  return successResponse(result.data,"Support SLA warning check completed.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 if(action==="warning-policy-save"){
  const eventType=body.eventType==="sla_first_response_warning"||body.eventType==="sla_resolution_warning"?body.eventType:"";
  const threshold=Number(body.thresholdMinutes);
  if(!eventType||typeof body.isEnabled!=="boolean"||!Number.isInteger(threshold)||threshold<1||threshold>10080||
    typeof body.notifyAssignedStaff!=="boolean"||typeof body.notifyTeamLeads!=="boolean"||typeof body.notifyGlobalSuperAdmins!=="boolean"){
   return badRequestResponse("Check the warning type, threshold and staff notification settings.",{requestId:context.requestId});
  }
  const result=await service.rpc("admin_support_sla_warning_policy_save_atomic",{
   p_actor_user_id:user.id,p_event_type:eventType,p_is_enabled:body.isEnabled,p_threshold_minutes:threshold,
   p_notify_assigned_staff:body.notifyAssignedStaff,p_notify_team_leads:body.notifyTeamLeads,
   p_notify_global_super_admins:body.notifyGlobalSuperAdmins,p_request_id:context.requestId
  });
  if(result.error)throw new Error("The support SLA warning policy could not be saved.");
  return successResponse(result.data,"Support SLA warning policy saved.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 if(action==="sweep"){
  const result=await service.rpc("admin_support_sla_breach_sweep_atomic",{p_actor_user_id:user.id,p_request_id:context.requestId});
  if(result.error)throw new Error("The support SLA breach check could not be completed.");
  return successResponse(result.data,"Support SLA breach check completed.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 if(!action||!UUID.test(idempotencyKey)||(policyId!==null&&!UUID.test(policyId))||
  (action==="save"&&(!/^[a-z0-9][a-z0-9_-]{2,63}$/.test(policyCode)||policyName.length<3||policyName.length>120||
   (countryCode!==null&&!/^[A-Z]{2}$/.test(countryCode))||
   (stateCode!==null&&(!countryCode||stateCode.length>80))||(cityCode!==null&&(!stateCode||cityCode.length>80))||
   (category!==null&&!CATEGORIES.includes(category))||(priority!==null&&!PRIORITIES.includes(priority))||!CLOCK_MODES.includes(clockMode)||
   !Number.isInteger(first)||first!<1||first!>525600||!Number.isInteger(resolution)||resolution!<first!||resolution!>525600||
   typeof body.isActive!=="boolean"))||(action==="deactivate"&&policyId===null)){
  return badRequestResponse("Check the policy name, scope, category, priority and valid response/resolution minutes.",{requestId:context.requestId});
 }
 const canonical={action,policyId,policyCode,policyName,countryCode,stateCode,cityCode,category,priority,first,resolution,active,clockMode};
 const payloadHash=await hashPayload(canonical);
 const result=action==="save"
  ?await service.rpc("admin_support_sla_policy_save_with_clock_atomic",{
    p_actor_user_id:user.id,p_idempotency_key:idempotencyKey,p_payload_hash:payloadHash,
    p_policy_id:policyId,p_policy_code:policyCode,p_policy_name:policyName,
    p_country_code:countryCode,p_state_code:stateCode,p_city_code:cityCode,
    p_ticket_category:category,p_minimum_priority:priority,
    p_first_response_minutes:first,p_resolution_minutes:resolution,
    p_is_active:active,p_sla_clock_mode:clockMode,p_request_id:context.requestId
   })
  :await service.rpc("admin_support_sla_policy_manage_atomic",{
    p_actor_user_id:user.id,p_idempotency_key:idempotencyKey,p_payload_hash:payloadHash,
    p_action:"deactivate",p_policy_id:policyId,p_request_id:context.requestId
   });
 if(result.error){const detail=(result.error.message||"").toLowerCase();if(detail.includes("not found"))return badRequestResponse("The selected SLA policy could not be found.",{requestId:context.requestId});if(detail.includes("invalid")||detail.includes("choose a policy"))return badRequestResponse("Check the policy details and try again.",{requestId:context.requestId});throw new Error("The support SLA policy could not be saved.");}
 return successResponse(result.data,action==="save"?"Support SLA policy saved.":"Support SLA policy deactivated.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-support-sla",allowedMethods:["GET","POST"]});
Deno.serve(handler);
