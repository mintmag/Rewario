import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { createdResponse, successResponse } from "../_shared/response.ts";
import { assertAllowedKeys, assertObject, parseJsonRequest, requiredString, ValidationError } from "../_shared/validation.ts";

const READ={name:"admin-pricing-revision-read",limit:60,windowSeconds:900};
const WRITE={name:"admin-pricing-revision-write",limit:12,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const handler=createEdgeHandler(async(request,context)=>{
 const userClient=createSupabaseUserClient(request);
 const user=await requireAuthenticatedUser(request,userClient);
 const service=createSupabaseServiceRoleClient();
 await requirePermission(user.id,"manage_pricing",service,{scopeType:"global",scopeId:"*"});
 await requireRateLimit({policy:request.method==="GET"?READ:WRITE,identifier:getUserRateLimitIdentifier(user.id),store:createSupabaseRateLimitStore(service)});
 if(request.method==="GET"){
  const {data,error}=await service.from("pricing_rule_revision_requests")
   .select("id,request_reference,pricing_rule_id,requested_by,request_status,proposed_rule,decision_note,resulting_version,created_at,reviewed_at")
   .order("created_at",{ascending:false}).limit(100);
  if(error) throw new Error("Pricing revisions could not be loaded.");
  return successResponse({requests:(data||[]).map(x=>({...x,canReview:x.requested_by!==user.id,submittedByCurrentUser:x.requested_by===user.id}))},"Pricing revisions loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 const body=await parseJsonRequest(request,24*1024); assertObject(body);
 assertAllowedKeys(body,["pricing_rule_id","proposal"]);
 const ruleId=requiredString(body,"pricing_rule_id",{minLength:36,maxLength:36});
 if(!UUID.test(ruleId)) throw new ValidationError("Choose a valid pricing rule.");
 const proposal=body.proposal; assertObject(proposal); assertAllowedKeys(proposal,["rule","components"]);
 assertObject(proposal.rule);
 if(!Array.isArray(proposal.components)||proposal.components.length<1||proposal.components.length>30) throw new ValidationError("A revision must include between 1 and 30 price components.");
 const rule=proposal.rule as Record<string,unknown>;
 const allowed=["rule_code","rule_name","description","category_id","country_code","state_code","city_code","currency_code","pricing_method","base_amount_minor","minimum_amount_minor","maximum_amount_minor","priority","valid_from","valid_until","is_active"];
 for(const key of Object.keys(rule)) if(!allowed.includes(key)) throw new ValidationError("The revision contains an unsupported rule field.");
 const components=proposal.components.map((value:unknown)=>{assertObject(value);assertAllowedKeys(value,["component_id","calculation_order","amount_minor","minimum_amount_minor","maximum_amount_minor","is_mandatory"]);return value;});
 const {data,error}=await service.rpc("submit_pricing_rule_revision",{p_requested_by:user.id,p_pricing_rule_id:ruleId,p_proposed_rule:{rule,components}});
 if(error||!Array.isArray(data)||!data[0]?.request_id) throw Object.assign(new Error("The pricing revision could not be submitted. Check the details and try again."),{status:422,code:"PRICING_REVISION_REJECTED"});
 const result=data[0];
 try{await createAuditService(service).record({category:"pricing",action:"revision_submitted",outcome:"pending",actor:{type:"admin",id:user.id},resource:{type:"pricing_rule",id:ruleId,name:result.request_reference},description:"A pricing-rule revision was submitted for independent review.",request:{requestId:context.requestId,method:"POST",path:"/admin-pricing-revisions"},metadata:{requestReference:result.request_reference,componentCount:components.length}});}catch(e){context.logger.error("Pricing revision audit could not be persisted.",e);}
 return createdResponse({id:result.request_id,reference:result.request_reference,status:"pending_approval"},"Pricing revision submitted for independent review.",{requestId:context.requestId});
},{functionName:"admin-pricing-revisions",allowedMethods:["GET","POST"]});
Deno.serve(handler);
