/**
 * Rewario — recipient-confirmed Surprise delivery.
 * Only an approved assigned agent may submit the code after physical handover.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"surprise-delivery-recipient-otp-confirm",limit:10,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function sha256Hex(value:string):Promise<string>{
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
 return Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,"0")).join("");
}
const handler=createEdgeHandler(async(request,context)=>{
 const userClient=createSupabaseUserClient(request);
 const user=await requireAuthenticatedUser(request,userClient);
 const service=createSupabaseServiceRoleClient();
 await requirePermission(user.id,"perform_delivery_job",service,{scopeType:"global",scopeId:"*"});
 const body=await parseJsonRequest(request,2048);
 const jobId=typeof body.job_id==="string"?body.job_id.trim():"";
 const otp=typeof body.otp==="string"?body.otp.trim():"";
 if(!UUID.test(jobId)||!/^\d{6}$/.test(otp)) throw new ValidationError("Enter the six-digit code sent to the recipient.",[
  {path:"job_id",message:"A valid assigned delivery is required."},
  {path:"otp",message:"Enter the six-digit recipient code."}
 ]);
 const limiter=createSupabaseRateLimitStore(service);
 await requireRateLimit({policy:POLICY,identifier:getRequestIpIdentifier(request)+":job:"+jobId,store:limiter});
 const agent=await service.from("surprise_delivery_agents").select("id,approval_status").eq("user_id",user.id).maybeSingle();
 if(agent.error||!agent.data||agent.data.approval_status!=="approved") return notFoundResponse("This delivery cannot be confirmed.",{requestId:context.requestId});
 const job=await service.from("surprise_delivery_jobs").select("id,job_status").eq("id",jobId).eq("agent_id",agent.data.id).maybeSingle();
 if(job.error||!job.data||job.data.job_status!=="out_for_delivery") return notFoundResponse("This delivery cannot be confirmed.",{requestId:context.requestId});
 const pepper=Deno.env.get("SURPRISE_DELIVERY_OTP_PEPPER")?.trim()??"";
 if(new TextEncoder().encode(pepper).length<32) throw new Error("Recipient delivery verification is not configured.");
 const challenge=await service.from("surprise_delivery_otp_challenges").select("id").eq("job_id",jobId).is("consumed_at",null).is("invalidated_at",null).maybeSingle();
 if(challenge.error||!challenge.data) return notFoundResponse("The recipient code is incorrect, expired or already used.",{requestId:context.requestId});
 const otpHash=await sha256Hex(pepper+":"+challenge.data.id+":"+otp);
 const result=await service.rpc("confirm_surprise_delivery_with_otp",{
  p_job_id:jobId,p_agent_id:agent.data.id,p_actor_user_id:user.id,
  p_otp_hash:otpHash,p_idempotency_key:crypto.randomUUID()
 });
 if(result.error) {
  if(result.error.code==="40001") return notFoundResponse("This delivery is not ready for recipient confirmation.",{requestId:context.requestId});
  throw new Error("Recipient delivery confirmation could not be recorded.");
 }
 if(result.data!==true) return notFoundResponse("The recipient code is incorrect, expired or already used.",{requestId:context.requestId});
 return successResponse({job_id:jobId,job_status:"delivered",message:"Recipient verification succeeded. The Surprise delivery has been recorded as delivered."},"Delivery verified and completed.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"verify-surprise-delivery-otp",allowedMethods:["POST"]});
Deno.serve(handler);
