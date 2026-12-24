/**
 * Sender-facing private proof review.
 * A sender may view only their own paid Surprise proof and decide against
 * the exact latest immutable revision digest. This never dispatches printing.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { jsonResponse, conflictResponse } from "../_shared/response.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/i;
const BUCKET = "rewario-physical-card-proofs-private";

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  const body = await parseJsonRequest(request, 8 * 1024);
  if (!body || Object.keys(body).some((key) => !["print_job_id","action","revision_number","content_hash","note"].includes(key)) ||
      typeof body.print_job_id !== "string" || !UUID.test(body.print_job_id) ||
      !["view","approve","request_revision"].includes(body.action)) {
    throw new ValidationError("The proof review request is invalid.", [{path:"request",message:"Provide a valid print job and review action."}]);
  }

  const jobResult = await service.from("surprise_print_jobs")
    .select("id,print_job_reference,order_id,job_status,order:surprise_orders!inner(sender_user_id,payment_status,includes_physical_card,order_status)")
    .eq("id", body.print_job_id).maybeSingle();
  if (jobResult.error) throw new Error("The proof review could not be checked.");
  const job = jobResult.data as any;
  if (!job || job.order?.sender_user_id !== user.id || job.order?.payment_status !== "paid" ||
      job.order?.includes_physical_card !== true ||
      ["cancelled","payment_failed","refund_pending","refunded"].includes(job.order?.order_status)) {
    return conflictResponse("This proof is not available for this account.", {requestId:context.requestId});
  }

  const revisionResult = await service.from("surprise_print_revisions")
    .select("id,revision_number,content_hash,preview_file_reference,revision_status,sender_review_status,submitted_at")
    .eq("print_job_id", job.id).order("revision_number",{ascending:false}).limit(1).maybeSingle();
  if (revisionResult.error) throw new Error("The latest proof revision could not be loaded.");
  const revision = revisionResult.data as any;
  if (!revision || revision.revision_status !== "submitted" || !HASH.test(revision.content_hash ?? "") ||
      typeof revision.preview_file_reference !== "string" || revision.preview_file_reference.includes("..") ||
      revision.preview_file_reference.startsWith("/") || /^https?:/i.test(revision.preview_file_reference)) {
    return conflictResponse("There is no reviewable proof for this order yet.", {requestId:context.requestId});
  }

  if (body.action === "view") {
    const signed = await service.storage.from(BUCKET).createSignedUrl(revision.preview_file_reference, 180);
    if (signed.error || !signed.data?.signedUrl) throw new Error("The private proof preview could not be opened.");
    return jsonResponse({success:true,data:{
      print_job_reference:job.print_job_reference,revision_number:revision.revision_number,
      content_hash:revision.content_hash,proof_url:signed.data.signedUrl,
      expires_in_seconds:180,sender_review_status:revision.sender_review_status,
      print_dispatch_enabled:false,
    }},{requestId:context.requestId,cacheControl:"no-store"});
  }

  if (!Number.isSafeInteger(body.revision_number) || body.revision_number !== revision.revision_number ||
      typeof body.content_hash !== "string" || !HASH.test(body.content_hash) ||
      body.content_hash !== revision.content_hash ||
      (body.note !== undefined && body.note !== null && (typeof body.note !== "string" || body.note.length > 1000)) ||
      (body.action === "request_revision" && (typeof body.note !== "string" || body.note.trim().length < 10))) {
    throw new ValidationError("The proof review details are invalid or stale.", [{path:"content_hash",message:"Review the latest proof and submit its exact revision hash."}]);
  }

  const decision = body.action === "approve" ? "approved" : "revision_requested";
  const result = await service.rpc("record_surprise_print_sender_review", {
    p_sender_user_id:user.id,p_print_job_id:job.id,p_revision_number:revision.revision_number,
    p_content_hash:revision.content_hash,p_decision:decision,p_note:body.note ?? null,
  });
  if (result.error) {
    if (["40001","42501","P0002"].includes(result.error.code ?? "")) {
      return conflictResponse("This proof is no longer available for that decision. Refresh the latest revision.",{requestId:context.requestId});
    }
    throw new Error("The sender proof decision could not be recorded.");
  }
  return jsonResponse({success:true,message:decision === "approved"
    ? "Your card proof approval has been recorded. Production still requires separate internal checks."
    : "Your revision request has been recorded. A new proof must be generated before you can approve it.",
    data:{...result.data,print_dispatch_enabled:false,internal_production_approval:"pending"}},
    {requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"review-physical-card-proof",allowedMethods:["POST"]});

Deno.serve(handler);
