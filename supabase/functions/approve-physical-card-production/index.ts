/**
 * Independent internal review of the exact sender-approved physical-card proof.
 * Approval changes the job to approved only; it does not enqueue or dispatch it.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { jsonResponse, conflictResponse } from "../_shared/response.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/i;

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request,userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id,"approve_physical_card_production",service,{scopeType:"global",scopeId:"*"});

  const body = await parseJsonRequest(request,8*1024);
  if (!body || Object.keys(body).some((key)=>!["print_job_id","revision_number","content_hash","decision","note"].includes(key)) ||
      typeof body.print_job_id!=="string" || !UUID.test(body.print_job_id) ||
      !["approve","reject"].includes(body.decision) ||
      !Number.isSafeInteger(body.revision_number) || body.revision_number<1 ||
      typeof body.content_hash!=="string" || !HASH.test(body.content_hash) ||
      (body.note!==undefined && body.note!==null && (typeof body.note!=="string" || body.note.length>1000)) ||
      (body.decision==="reject" && (typeof body.note!=="string" || body.note.trim().length<10))) {
    throw new ValidationError("The production review request is invalid.",[{path:"request",message:"Provide the latest proof revision, its exact hash and a valid decision."}]);
  }

  const decision = body.decision==="approve" ? "approved" : "rejected";
  const result = await service.rpc("record_physical_card_production_approval",{
    p_reviewer_user_id:user.id,p_print_job_id:body.print_job_id,
    p_revision_number:body.revision_number,p_content_hash:body.content_hash,
    p_decision:decision,p_note:body.note??null,
  });
  if(result.error) {
    if(["40001","42501","P0002","55000"].includes(result.error.code??"")) {
      return conflictResponse("Production approval is blocked because the order, sender approval, revision or production readiness has changed.",{requestId:context.requestId});
    }
    throw new Error("The production review could not be recorded.");
  }
  return jsonResponse({success:true,message:decision==="approved"
    ? "Internal production approval recorded. The job is approved but has not been queued or sent to a printer."
    : "The proof was rejected. A revised proof and fresh sender approval are required.",
    data:{...result.data,print_dispatch_enabled:false,production_file_ready:false}},
    {requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"approve-physical-card-production",allowedMethods:["POST"]});

Deno.serve(handler);
