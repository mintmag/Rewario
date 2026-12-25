import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-support-sla-report", limit: 20, windowSeconds: 900 };
const forbidden=(requestId:string)=>new Response(JSON.stringify({
 success:false,message:"Only the global Super Admin can view platform-wide SLA reports.",request_id:requestId,
}),{status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const roles=await service.from("user_roles").select("role_key,scope_type,scope_id").eq("user_id",user.id);
 if(roles.error)throw new Error("SLA report permissions could not be verified.");
 const globalAdmin=(roles.data??[]).some((r:{role_key:string;scope_type:string;scope_id:string})=>
  r.role_key==="super_admin"&&r.scope_type==="global"&&r.scope_id==="*");
 if(!globalAdmin)return forbidden(context.requestId);
 const url=new URL(request.url);
 const from=url.searchParams.get("from")||"";
 const to=url.searchParams.get("to")||"";
 const fromDate=new Date(from),toDate=new Date(to);
 if(!from||!to||!Number.isFinite(fromDate.getTime())||!Number.isFinite(toDate.getTime())||
  fromDate>=toDate||toDate.getTime()-fromDate.getTime()>90*24*60*60*1000||toDate.getTime()>Date.now()+24*60*60*1000){
  return badRequestResponse("Choose a valid reporting period of no more than 90 days.",{requestId:context.requestId});
 }
 const result=await service.rpc("admin_support_sla_performance_report",{
  p_actor_user_id:user.id,p_from:fromDate.toISOString(),p_to:toDate.toISOString()
 });
 if(result.error)throw new Error("The support SLA performance report could not be loaded.");
 return successResponse(result.data,"Support SLA performance report loaded.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-support-sla-report",allowedMethods:["GET"]});
Deno.serve(handler);
