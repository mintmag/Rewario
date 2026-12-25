import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requireAnyPermission, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const BUCKET = "rewario-merchant-verification-private";
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "cac_certificate", "business_registration", "tax_document", "identity_document",
  "address_proof", "bank_account_confirmation", "signed_agreement", "other",
]);
const MIME_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POLICY: RateLimitPolicy = { name: "admin-merchant-verification-evidence", limit: 30, windowSeconds: 900 };

function firstRecord(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return value[0] && typeof value[0] === "object" ? value[0] as Record<string, unknown> : null;
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function safeFileName(value: string | null): string {
  let decoded = value ?? "";
  try { decoded = decodeURIComponent(decoded); } catch { decoded = ""; }
  const normalized = decoded.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\/\\]/g, "_").replace(/\s+/g, " ").trim();
  return normalized.slice(0, 180);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hasExpectedSignature(bytes: Uint8Array, mime: string): boolean {
  if (mime === "application/pdf") {
    return bytes.length >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
  }
  if (mime === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/png") {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
      bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (mime === "image/webp") {
    return bytes.length >= 12 &&
      new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" &&
      new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP";
  }
  return false;
}

async function readBounded(request: Request): Promise<Uint8Array> {
  if (!request.body) throw new Error("A file body is required.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > MAX_FILE_BYTES) {
        await reader.cancel();
        throw new Error("The evidence file exceeds the 10 MB limit.");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total < 1) throw new Error("The evidence file is empty.");
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function getActor(request: Request) {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const roleSnapshot = authorization.isSuperAdmin
    ? "super_admin"
    : authorization.roles.map((role) => role.roleKey).sort().join(",") || "delegated_marketplace_manager";
  return { user, service, roleSnapshot, authorization };
}

const handler = createEdgeHandler(async (request, context) => {
  const { user, service, roleSnapshot, authorization } = await getActor(request);
  const url = new URL(request.url);

  if (request.method === "GET") {
    await requireAnyPermission(user.id, ["manage_marketplace", "propose_marketplace_verification_decisions", "approve_marketplace_verification_decisions"], service, { scopeType: "global", scopeId: "*" });
    const caseId = url.searchParams.get("caseId") ?? "";
    if (!UUID_PATTERN.test(caseId)) {
      return badRequestResponse("A valid verification case ID is required.", { requestId: context.requestId });
    }
    const caseResult = await service.from("marketplace_merchant_verification_cases")
      .select("id,case_reference,case_status,merchant_id,opened_at,submitted_at")
      .eq("id", caseId).maybeSingle();
    if (caseResult.error) throw new Error("The verification case could not be loaded.");
    if (!caseResult.data) return badRequestResponse("The verification case was not found.", { requestId: context.requestId });

    const evidenceResult = await service.from("marketplace_merchant_verification_evidence")
      .select("id,evidence_type,evidence_status,original_file_name,mime_type,file_size_bytes,uploaded_by_admin_user_id,reviewed_by_admin_user_id,review_note,created_at,reviewed_at,private_storage_bucket,private_storage_object_path")
      .eq("verification_case_id", caseId).order("created_at", { ascending: false }).limit(100);
    if (evidenceResult.error) throw new Error("Verification evidence could not be loaded.");

    const evidence = [];
    for (const item of evidenceResult.data ?? []) {
      const signed = await service.storage.from(BUCKET).createSignedUrl(
        item.private_storage_object_path,
        60,
        { download: item.original_file_name },
      );
      evidence.push({
        id: item.id,
        evidenceType: item.evidence_type,
        status: item.evidence_status,
        fileName: item.original_file_name,
        mimeType: item.mime_type,
        fileSizeBytes: Number(item.file_size_bytes),
        uploadedBy: item.uploaded_by_admin_user_id,
        reviewedBy: item.reviewed_by_admin_user_id,
        reviewNote: item.review_note,
        createdAt: item.created_at,
        reviewedAt: item.reviewed_at,
        downloadUrl: signed.error ? null : signed.data?.signedUrl ?? null,
      });
    }
    return successResponse({
      verificationCase: {
        id: caseResult.data.id,
        reference: caseResult.data.case_reference,
        status: caseResult.data.case_status,
        merchantId: caseResult.data.merchant_id,
        openedAt: caseResult.data.opened_at,
        submittedAt: caseResult.data.submitted_at,
      },
      evidence,
      downloadLinkLifetimeSeconds: 60,
      capabilities: {
        upload: (authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace")) && ["opened", "awaiting_evidence", "under_review"].includes(caseResult.data.case_status),
        review: authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace"),
        merchantApproval: false,
        merchantActivation: false,
      },
    }, "Merchant verification evidence loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  await requirePermission(user.id, "manage_marketplace", service, { scopeType: "global", scopeId: "*" });
  const action = request.headers.get("X-Rewario-Action") ?? "";
  if (action === "upload") {
    const caseId = request.headers.get("X-Verification-Case-Id") ?? "";
    const evidenceType = request.headers.get("X-Evidence-Type") ?? "";
    const mimeType = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
    const fileName = safeFileName(request.headers.get("X-File-Name"));
    const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
    if (!UUID_PATTERN.test(caseId) || !ALLOWED_TYPES.has(evidenceType) ||
        !MIME_TYPES.has(mimeType) || !fileName || !UUID_PATTERN.test(idempotencyKey)) {
      return badRequestResponse("The evidence upload details are invalid.", { requestId: context.requestId });
    }

    let bytes: Uint8Array;
    try { bytes = await readBounded(request); }
    catch (error) { return badRequestResponse(error instanceof Error ? error.message : "The evidence file could not be read.", { requestId: context.requestId }); }
    if (bytes.byteLength > MAX_FILE_BYTES || !hasExpectedSignature(bytes, mimeType)) {
      return badRequestResponse("The file content does not match an allowed PDF or image format.", { requestId: context.requestId });
    }

    const fileHash = await sha256(bytes);
    const normalized = { caseId, evidenceType, fileName, mimeType, fileSizeBytes: bytes.byteLength, sha256: fileHash };
    const payloadHash = await sha256(new TextEncoder().encode(JSON.stringify(normalized)));
    const proposedPath = "merchant-verification/" + caseId + "/" + crypto.randomUUID();
    const sessionResult = await service.rpc("create_marketplace_merchant_evidence_upload_session", {
      p_admin_user_id: user.id,
      p_idempotency_key: idempotencyKey,
      p_payload_hash: payloadHash,
      p_verification_case_id: caseId,
      p_evidence_type: evidenceType,
      p_original_file_name: fileName,
      p_mime_type: mimeType,
      p_file_size_bytes: bytes.byteLength,
      p_sha256_hex: fileHash,
      p_storage_object_path: proposedPath,
    });
    if (sessionResult.error) {
      if (sessionResult.error.code === "22023") return badRequestResponse("The verification case or upload request is invalid. Use a new idempotency key for a different file.", { requestId: context.requestId });
      throw new Error("A secure evidence upload session could not be created.");
    }
    const session = firstRecord(sessionResult.data);
    if (!session || typeof session.upload_session_id !== "string" ||
        typeof session.storage_object_path !== "string" || typeof session.session_status !== "string") {
      throw new Error("The evidence upload session returned an invalid response.");
    }
    if (session.session_status === "completed" && typeof session.evidence_id === "string") {
      return successResponse({ evidenceId: session.evidence_id, status: "completed", replayed: true }, "Previously completed evidence upload returned safely.", { requestId: context.requestId, cacheControl: "no-store" });
    }

    const storage = service.storage.from(BUCKET);
    const uploaded = await storage.upload(session.storage_object_path, bytes, {
      contentType: mimeType,
      cacheControl: "0",
      upsert: false,
    });
    if (uploaded.error) {
      // A retry after an interrupted DB finalisation may find the object already present.
      const existing = await storage.download(session.storage_object_path);
      if (existing.error || !existing.data) throw new Error("The evidence file could not be stored securely.");
      const existingBytes = new Uint8Array(await existing.data.arrayBuffer());
      if (existingBytes.byteLength !== bytes.byteLength || await sha256(existingBytes) !== fileHash) {
        throw new Error("An existing upload object does not match this request.");
      }
    }

    const complete = await service.rpc("complete_marketplace_merchant_evidence_upload", {
      p_admin_user_id: user.id,
      p_admin_role_snapshot: roleSnapshot,
      p_upload_session_id: session.upload_session_id,
      p_request_id: context.requestId,
    });
    if (complete.error) {
      if (complete.error.code === "22023") {
        await storage.remove([session.storage_object_path]);
        return badRequestResponse("The verification case is no longer accepting this evidence.", { requestId: context.requestId });
      }
      throw new Error("The evidence file was stored but its verification record could not be finalised. Retry the same request with the same Idempotency-Key.");
    }
    const record = firstRecord(complete.data);
    if (!record || typeof record.evidence_id !== "string") throw new Error("The evidence completion returned an invalid result.");
    return successResponse({ evidenceId: record.evidence_id, status: record.evidence_status, replayed: record.created !== true }, record.created === true ? "Verification evidence uploaded." : "Existing evidence upload returned safely.", { requestId: context.requestId, cacheControl: "no-store", status: record.created === true ? 201 : 200 });
  }

  if (action === "review") {
    let body: unknown;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 4096) return badRequestResponse("The evidence review request is too large.", { requestId: context.requestId });
      body = JSON.parse(raw);
    } catch { return badRequestResponse("A valid evidence review JSON body is required.", { requestId: context.requestId }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return badRequestResponse("The evidence review request is invalid.", { requestId: context.requestId });
    const value = body as Record<string, unknown>;
    if (Object.keys(value).some((key) => !["evidenceId", "decision", "reviewNote"].includes(key)) ||
        typeof value.evidenceId !== "string" || !UUID_PATTERN.test(value.evidenceId) ||
        (value.decision !== "accepted" && value.decision !== "rejected") ||
        (value.reviewNote !== undefined && value.reviewNote !== null &&
          (typeof value.reviewNote !== "string" || value.reviewNote.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value.reviewNote)))) {
      return badRequestResponse("The evidence review fields are invalid.", { requestId: context.requestId });
    }
    const reviewed = await service.rpc("review_marketplace_merchant_verification_evidence", {
      p_reviewer_admin_user_id: user.id,
      p_admin_role_snapshot: roleSnapshot,
      p_evidence_id: value.evidenceId,
      p_decision: value.decision,
      p_review_note: typeof value.reviewNote === "string" ? value.reviewNote.trim() : null,
      p_request_id: context.requestId,
    });
    if (reviewed.error) {
      if (reviewed.error.code === "42501") return badRequestResponse("The uploader cannot review their own evidence.", { requestId: context.requestId });
      if (reviewed.error.code === "22023") return badRequestResponse("The evidence is no longer available for review.", { requestId: context.requestId });
      throw new Error("The evidence review could not be recorded.");
    }
    const record = firstRecord(reviewed.data);
    if (!record || typeof record.evidence_id !== "string") throw new Error("The evidence review returned an invalid result.");
    return successResponse({ evidenceId: record.evidence_id, status: record.evidence_status, verificationCaseId: record.verification_case_id }, "Evidence review recorded. Merchant verification and activation remain separate decisions.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  return badRequestResponse("Choose a supported evidence action.", { requestId: context.requestId });
}, { functionName: "admin-merchant-verification-evidence", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
