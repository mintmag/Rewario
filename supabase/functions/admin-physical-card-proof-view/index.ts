/**
 * Staff-only preview of the latest private physical-card proof revision.
 * Returns a short-lived signed URL; never exposes storage paths or recipient data.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, successResponse } from "../_shared/response.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BUCKET = "rewario-physical-card-proofs-private";
const TTL_SECONDS = 180;
const POLICY: RateLimitPolicy = { name: "admin-physical-card-proof-view", limit: 40, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_physical_card_catalogue", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const body = await parseJsonRequest(request, 2048);
  if (!body || Object.keys(body).some((key) => key !== "print_job_id") ||
      typeof body.print_job_id !== "string" || !UUID.test(body.print_job_id)) {
    throw new ValidationError("A valid physical-card print job is required.", [
      { path: "print_job_id", message: "Provide a valid print-job reference." },
    ]);
  }

  const jobResult = await service.from("surprise_print_jobs")
    .select("id,print_job_reference,order_id,job_status,approval_status,order:surprise_orders!inner(payment_status,includes_physical_card,order_status)")
    .eq("id", body.print_job_id)
    .maybeSingle();
  if (jobResult.error) throw new Error("The physical-card proof job could not be checked.");
  const job = jobResult.data as any;
  if (!job || job.order?.payment_status !== "paid" || job.order?.includes_physical_card !== true ||
      ["cancelled", "payment_failed", "refund_pending", "refunded"].includes(job.order?.order_status)) {
    return conflictResponse("This paid physical-card proof is not available for staff review.", { requestId: context.requestId });
  }

  const revisionResult = await service.from("surprise_print_revisions")
    .select("revision_number,content_hash,preview_file_reference,revision_status,sender_review_status,submitted_at")
    .eq("print_job_id", job.id)
    .order("revision_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (revisionResult.error) throw new Error("The latest physical-card proof revision could not be loaded.");
  const revision = revisionResult.data as any;
  if (!revision || !["submitted", "approved"].includes(revision.revision_status) ||
      !/^[a-f0-9]{64}$/i.test(revision.content_hash ?? "") ||
      typeof revision.preview_file_reference !== "string" ||
      revision.preview_file_reference.startsWith("/") ||
      revision.preview_file_reference.includes("..") ||
      /^https?:/i.test(revision.preview_file_reference)) {
    return conflictResponse("There is no current reviewable proof for this print job.", { requestId: context.requestId });
  }

  const signed = await service.storage.from(BUCKET).createSignedUrl(revision.preview_file_reference, TTL_SECONDS);
  if (signed.error || !signed.data?.signedUrl) throw new Error("The private physical-card proof preview could not be opened.");

  const audit = createAuditService(service);
  await audit.record({
    category: "gift",
    action: "physical_card_proof_viewed",
    outcome: "success",
    actor: { type: "admin", id: user.id },
    resource: { type: "physical_card_print_job", id: job.id, name: job.print_job_reference },
    description: "Authorised staff opened a short-lived private physical-card proof preview.",
    request: { requestId: context.requestId, correlationId: context.requestId, method: request.method, path: new URL(request.url).pathname },
    metadata: {
      revision_number: revision.revision_number,
      content_hash: revision.content_hash,
      sender_review_status: revision.sender_review_status,
      expires_in_seconds: TTL_SECONDS,
    },
  });

  return successResponse({
    print_job_reference: job.print_job_reference,
    job_status: job.job_status,
    approval_status: job.approval_status,
    revision_number: revision.revision_number,
    content_hash: revision.content_hash,
    sender_review_status: revision.sender_review_status,
    proof_url: signed.data.signedUrl,
    expires_in_seconds: TTL_SECONDS,
    print_dispatch_enabled: false,
  }, "The private physical-card proof is available for staff review.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-physical-card-proof-view", allowedMethods: ["POST"] });

Deno.serve(handler);
