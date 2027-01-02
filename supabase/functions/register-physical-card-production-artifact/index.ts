/**
 * Trusted converter callback for registering a physical-card production PDF.
 * This endpoint is not a print queue and never dispatches to a printer.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, createdResponse, jsonResponse } from "../_shared/response.ts";
import {
  validatePhysicalCardProductionExport,
  type PhysicalCardProductionExportAttestation,
} from "../_shared/physical-card-production-export.ts";

const BUCKET = "rewario-physical-card-production-private";
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/i;

async function secretMatches(supplied: string, expected: string): Promise<boolean> {
  if (supplied.length < 32 || expected.length < 32) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a), right = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}
function decodePdfBase64(value: unknown): Uint8Array {
  if (typeof value !== "string" || value.length < 24 || value.length > Math.ceil(MAX_PDF_BYTES * 4 / 3) + 8 ||
      value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new ValidationError("The production PDF payload is invalid.", [{ path: "pdf_base64", message: "Provide a bounded base64-encoded PDF." }]);
  }
  let binary: string;
  try { binary = atob(value); } catch {
    throw new ValidationError("The production PDF payload is invalid.", [{ path: "pdf_base64", message: "The PDF encoding is malformed." }]);
  }
  if (binary.length > MAX_PDF_BYTES) throw new ValidationError("The production PDF is too large.", [{ path: "pdf_base64", message: "The PDF must not exceed 8 MB." }]);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
async function ensurePrivateBucket(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const listed = await service.storage.listBuckets();
  if (listed.error) throw new Error("Private production storage could not be checked.");
  const existing = listed.data.find((bucket) => bucket.name === BUCKET);
  if (existing) {
    if (existing.public !== false) throw new Error("Production artifact storage must remain private.");
    return;
  }
  const created = await service.storage.createBucket(BUCKET, {
    public: false, fileSizeLimit: MAX_PDF_BYTES, allowedMimeTypes: ["application/pdf"],
  });
  if (created.error && !/already exists|duplicate/i.test(created.error.message)) {
    throw new Error("Private production artifact storage is unavailable.");
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const expectedSecret = Deno.env.get("REWARIO_PRODUCTION_EXPORT_SECRET")?.trim() ?? "";
  const suppliedSecret = request.headers.get("x-rewario-production-export")?.trim() ?? "";
  if (!await secretMatches(suppliedSecret, expectedSecret)) {
    return jsonResponse({ success: false, message: "Not authorised." }, { status: 401, requestId: context.requestId });
  }

  const body = await parseJsonRequest(request, MAX_BODY_BYTES);
  if (!body || Object.keys(body).some((key) =>
    !["print_job_id", "revision_number", "revision_content_hash", "pdf_base64", "attestation"].includes(key)
  ) || typeof body.print_job_id !== "string" || !UUID.test(body.print_job_id) ||
      !Number.isSafeInteger(body.revision_number) || Number(body.revision_number) < 1 ||
      typeof body.revision_content_hash !== "string" || !HASH.test(body.revision_content_hash) ||
      !body.attestation || typeof body.attestation !== "object" || Array.isArray(body.attestation)) {
    throw new ValidationError("The production export registration is invalid.", [
      { path: "request", message: "Supply the approved job, exact revision hash, PDF and converter attestation." },
    ]);
  }

  const service = createSupabaseServiceRoleClient();
  const jobResult = await service.from("surprise_print_jobs").select(
    "id,job_status,approval_status,approved_content_hash,specification_id,print_option_id," +
    "order:surprise_orders!inner(id,payment_status,order_status,includes_physical_card)," +
    "specification:surprise_print_specifications!inner(id,card_width_mm,card_height_mm,is_active,production_ready)," +
    "print_option:surprise_print_options!inner(id,is_active,is_temporarily_unavailable,specification_id,available_from,available_until)",
  ).eq("id", body.print_job_id).maybeSingle();
  const job = jobResult.data as any;
  if (jobResult.error) throw new Error("The approved print job could not be checked.");
  if (!job || job.job_status !== "approved" || job.approval_status !== "approved" ||
      job.approved_content_hash !== body.revision_content_hash ||
      job.order?.payment_status !== "paid" || job.order?.includes_physical_card !== true ||
      ["cancelled", "payment_failed", "refund_pending", "refunded"].includes(job.order?.order_status) ||
      job.specification?.is_active !== true || job.specification?.production_ready !== true ||
      job.print_option?.is_active !== true || job.print_option?.is_temporarily_unavailable === true ||
      job.print_option?.specification_id !== job.specification?.id) {
    return conflictResponse("This job has not passed the current payment, stock and approval gates.", { requestId: context.requestId });
  }
  const now = Date.now();
  if ((job.print_option.available_from && Date.parse(job.print_option.available_from) > now) ||
      (job.print_option.available_until && Date.parse(job.print_option.available_until) <= now)) {
    return conflictResponse("The selected print stock is outside its availability window.", { requestId: context.requestId });
  }

  const revisionResult = await service.from("surprise_print_revisions")
    .select("id,revision_number,revision_status,content_hash,sender_review_status,production_review_status")
    .eq("print_job_id", job.id).eq("revision_number", body.revision_number).maybeSingle();
  const revision = revisionResult.data as any;
  const latestResult = await service.from("surprise_print_revisions").select("revision_number")
    .eq("print_job_id", job.id).order("revision_number", { ascending: false }).limit(1);
  if (revisionResult.error || latestResult.error) throw new Error("The approved revision could not be checked.");
  if (!revision || Number(latestResult.data?.[0]?.revision_number) !== Number(body.revision_number) ||
      revision.revision_status !== "approved" || revision.sender_review_status !== "approved" ||
      revision.production_review_status !== "approved" || revision.content_hash !== body.revision_content_hash) {
    return conflictResponse("Only the exact latest sender-approved and internally approved revision may be exported.", { requestId: context.requestId });
  }

  const pdf = decodePdfBase64(body.pdf_base64);
  const attestation = body.attestation as PhysicalCardProductionExportAttestation;
  const attestationSecret = Deno.env.get("REWARIO_PRODUCTION_EXPORT_ATTESTATION_SECRET")?.trim() ?? "";\n  const validated = await validatePhysicalCardProductionExport(pdf, attestation, {
    revisionSha256: body.revision_content_hash,
    trimWidthMm: Number(job.specification.card_width_mm),
    trimHeightMm: Number(job.specification.card_height_mm),
  }, attestationSecret);
  const storagePath = job.id + "/rev-" + body.revision_number + "/" + validated.pdfSha256 + ".pdf";
  await ensurePrivateBucket(service);
  const uploaded = await service.storage.from(BUCKET).upload(storagePath, pdf, {
    contentType: "application/pdf", upsert: false, cacheControl: "0",
  });
  if (uploaded.error) {
    if (/already exists|duplicate/i.test(uploaded.error.message)) {
      return conflictResponse("A production artifact already exists for this revision.", { requestId: context.requestId });
    }
    throw new Error("The private production PDF could not be stored.");
  }

  const normalizedAttestation = {
    ...attestation,
    pdf_sha256: validated.pdfSha256,
    approved_revision_sha256: validated.revisionSha256,
    icc_profile_sha256: validated.iccProfileSha256,
    source_artwork_sha256: validated.sourceArtworkSha256,
  };
  const registered = await service.rpc("register_physical_card_production_artifact", {
    p_print_job_id: job.id,
    p_revision_number: Number(body.revision_number),
    p_revision_content_hash: body.revision_content_hash.toLowerCase(),
    p_pdf_sha256: validated.pdfSha256,
    p_storage_object_path: storagePath,
    p_attestation: normalizedAttestation,
  });
  if (registered.error) {
    await service.storage.from(BUCKET).remove([storagePath]);
    if (["40001", "42501", "P0002", "55000", "23505", "22023"].includes(registered.error.code ?? "")) {
      return conflictResponse("The export was stored temporarily but could not be registered because an approval, revision or production condition changed.", { requestId: context.requestId });
    }
    throw new Error("The production artifact registration failed.");
  }

  return createdResponse({
    ...registered.data,
    file_sha256: validated.pdfSha256,
    file_bytes: validated.pdfBytes,
    storage_bucket: BUCKET,
    private_storage: true,
    production_file_ready: true,
    print_dispatch_enabled: false,
  }, "The production PDF passed converter-attestation checks and was stored privately. It has not been sent to a printer.", { requestId: context.requestId });
}, { functionName: "register-physical-card-production-artifact", allowedMethods: ["POST"] });

Deno.serve(handler);
