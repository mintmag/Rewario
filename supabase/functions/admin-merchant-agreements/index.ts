import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requireAnyPermission, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const BUCKET = "rewario-merchant-agreements-private";
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POLICY: RateLimitPolicy = { name: "admin-merchant-agreements", limit: 24, windowSeconds: 900 };

function firstRecord(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return value[0] && typeof value[0] === "object" ? value[0] as Record<string, unknown> : null;
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function safeFileName(value: string | null): string {
  let decoded = value ?? "";
  try { decoded = decodeURIComponent(decoded); } catch { decoded = ""; }
  return decoded.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\/\\]/g, "_").replace(/\s+/g, " ").trim().slice(0, 180);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readBounded(request: Request): Promise<Uint8Array> {
  if (!request.body) throw new Error("A PDF document is required.");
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
        throw new Error("The agreement PDF exceeds the 15 MB limit.");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total < 1) throw new Error("The agreement PDF is empty.");
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function readJsonBodyBounded(request: Request, maximumBytes: number): Promise<string> {
  if (!request.body) throw new Error("A JSON body is required.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new Error("The agreement request is too large.");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(output);
}

async function hashPayload(value: unknown): Promise<string> {
  return await sha256(new TextEncoder().encode(JSON.stringify(value)));
}

async function actor(request: Request) {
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
    : authorization.roles.map((role) => role.roleKey).sort().join(",") || "delegated_agreement_operator";
  return { user, service, authorization, roleSnapshot };
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
}

async function uploadDocument(
  request: Request,
  context: { requestId: string },
  actorContext: Awaited<ReturnType<typeof actor>>,
  uploadKind: "issued_document" | "signed_copy",
) {
  const { user, service, roleSnapshot } = actorContext;
  const merchantId = request.headers.get("X-Merchant-Id") ?? "";
  const agreementId = request.headers.get("X-Agreement-Id");
  const fileName = safeFileName(request.headers.get("X-File-Name"));
  const contentType = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  if (!UUID_PATTERN.test(merchantId) || !UUID_PATTERN.test(idempotencyKey) ||
      !fileName || contentType !== "application/pdf" ||
      (uploadKind === "signed_copy" && (!agreementId || !UUID_PATTERN.test(agreementId))) ||
      (uploadKind === "issued_document" && agreementId)) {
    return badRequestResponse("The agreement upload headers are invalid.", { requestId: context.requestId });
  }

  let bytes: Uint8Array;
  try { bytes = await readBounded(request); }
  catch (error) { return badRequestResponse(error instanceof Error ? error.message : "The PDF could not be read.", { requestId: context.requestId }); }
  if (bytes.byteLength > MAX_FILE_BYTES || !isPdf(bytes)) {
    return badRequestResponse("The document content does not match an allowed PDF file.", { requestId: context.requestId });
  }

  let agreementVersion: string | null = null;
  let templateReference: string | null = null;
  let signerName: string | null = null;
  let signerTitle: string | null = null;
  let signerEmail: string | null = null;
  let signedOn: string | null = null;
  let signerAuthorityConfirmed = false;
  let agreementExpiresAt: string | null = null;

  if (uploadKind === "issued_document") {
    agreementVersion = request.headers.get("X-Agreement-Version")?.trim() ?? "";
    templateReference = request.headers.get("X-Template-Reference")?.trim() ?? "";
    const expiryHeader = request.headers.get("X-Agreement-Expires-At");
    if (!agreementVersion || agreementVersion.length > 40 || /[\u0000-\u001f\u007f]/.test(agreementVersion) ||
        !templateReference || templateReference.length > 120 || /[\u0000-\u001f\u007f]/.test(templateReference)) {
      return badRequestResponse("Agreement version and approved template reference are required.", { requestId: context.requestId });
    }
    if (expiryHeader) {
      const expiryTime = Date.parse(expiryHeader);
      if (!Number.isFinite(expiryTime) || expiryTime <= Date.now() || expiryTime > Date.now() + 5 * 365 * 24 * 60 * 60 * 1000) {
        return badRequestResponse("The agreement expiry date is invalid.", { requestId: context.requestId });
      }
      agreementExpiresAt = new Date(expiryTime).toISOString();
    }
  } else {
    signerName = request.headers.get("X-Signer-Name")?.trim() ?? "";
    signerTitle = request.headers.get("X-Signer-Title")?.trim() ?? "";
    signerEmail = request.headers.get("X-Signer-Email")?.trim().toLowerCase() ?? "";
    signedOn = request.headers.get("X-Signed-On") ?? "";
    signerAuthorityConfirmed = request.headers.get("X-Signer-Authority-Confirmed") === "true";
    const signedDate = new Date(signedOn + "T00:00:00.000Z");
    if (signerName.length < 2 || signerName.length > 150 || /[\u0000-\u001f\u007f]/.test(signerName) ||
        signerTitle.length < 2 || signerTitle.length > 100 || /[\u0000-\u001f\u007f]/.test(signerTitle) ||
        signerEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signerEmail) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(signedOn) || !signerAuthorityConfirmed ||
        request.headers.get("X-Agreement-Expires-At")) {
      return badRequestResponse("Signed-copy signer details and authority confirmation are required.", { requestId: context.requestId });
    }
  }

  const fileHash = await sha256(bytes);
  const normalized = {
    merchantId, agreementId: agreementId ?? null, uploadKind, agreementVersion,
    templateReference, agreementExpiresAt, fileName, contentType,
    fileSizeBytes: bytes.byteLength, sha256: fileHash, signerName, signerTitle,
    signerEmail, signedOn, signerAuthorityConfirmed,
  };
  const payloadHash = await hashPayload(normalized);
  const objectPath = "merchant-agreements/" + merchantId + "/" + uploadKind + "/" + crypto.randomUUID() + ".pdf";
  const sessionResult = await service.rpc("create_marketplace_merchant_agreement_upload_session", {
    p_admin_user_id: user.id,
    p_idempotency_key: idempotencyKey,
    p_payload_hash: payloadHash,
    p_merchant_id: merchantId,
    p_upload_kind: uploadKind,
    p_agreement_id: agreementId,
    p_agreement_version: agreementVersion,
    p_template_reference: templateReference,
    p_original_file_name: fileName,
    p_file_size_bytes: bytes.byteLength,
    p_sha256_hex: fileHash,
    p_storage_object_path: objectPath,
    p_signer_full_name: signerName,
    p_signer_title: signerTitle,
    p_signer_email: signerEmail,
    p_signer_authority_confirmed: signerAuthorityConfirmed,
    p_signed_on: signedOn,
    p_expires_at: agreementExpiresAt,
  });
  if (sessionResult.error) {
    if (sessionResult.error.code === "23505") return conflictResponse("A current agreement already exists or the agreement is no longer available for this upload.", { requestId: context.requestId });
    if (sessionResult.error.code === "22023") return badRequestResponse("The merchant or agreement is not eligible for this upload.", { requestId: context.requestId });
    throw new Error("A secure agreement upload session could not be created.");
  }
  const session = firstRecord(sessionResult.data);
  if (!session || typeof session.upload_session_id !== "string" ||
      typeof session.storage_object_path !== "string" || typeof session.session_status !== "string") {
    throw new Error("The agreement upload session returned an invalid result.");
  }
  if (session.session_status === "completed" && typeof session.agreement_id === "string") {
    return successResponse({ agreementId: session.agreement_id, status: "completed", replayed: true }, "Previously completed agreement upload returned safely.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const storage = service.storage.from(BUCKET);
  const uploaded = await storage.upload(session.storage_object_path, bytes, {
    contentType: "application/pdf", cacheControl: "0", upsert: false,
  });
  if (uploaded.error) {
    const existing = await storage.download(session.storage_object_path);
    if (existing.error || !existing.data) throw new Error("The agreement PDF could not be stored securely.");
    const existingBytes = new Uint8Array(await existing.data.arrayBuffer());
    if (existingBytes.byteLength !== bytes.byteLength || await sha256(existingBytes) !== fileHash) {
      throw new Error("An existing agreement upload object does not match this request.");
    }
  }

  const complete = await service.rpc("complete_marketplace_merchant_agreement_upload", {
    p_admin_user_id: user.id,
    p_admin_role_snapshot: roleSnapshot,
    p_upload_session_id: session.upload_session_id,
    p_request_id: context.requestId,
  });
  if (complete.error) {
    if (complete.error.code === "22023") {
      await storage.remove([session.storage_object_path]);
      return badRequestResponse("The agreement or merchant is no longer eligible to receive this document. Refresh the workspace and start a new upload.", { requestId: context.requestId });
    }
    if (complete.error.code === "23505") {
      await storage.remove([session.storage_object_path]);
      return conflictResponse("Another agreement operation completed first. Refresh the merchant agreement workspace before retrying.", { requestId: context.requestId });
    }
    throw new Error("The agreement PDF was stored but its record could not be finalised. Retry with the same Idempotency-Key.");
  }
  const record = firstRecord(complete.data);
  if (!record || typeof record.agreement_id !== "string") throw new Error("Agreement completion returned an invalid result.");
  return successResponse({
    agreementId: record.agreement_id,
    agreementReference: record.agreement_reference,
    status: record.agreement_status,
    created: record.created === true,
  }, record.created === true ? "Agreement document recorded." : "Existing agreement upload returned safely.", {
    requestId: context.requestId, cacheControl: "no-store", status: record.created === true ? 201 : 200,
  });
}

const handler = createEdgeHandler(async (request, context) => {
  const { user, service, authorization, roleSnapshot } = await actor(request);

  if (request.method === "GET") {
    await requireAnyPermission(user.id, [
      "manage_marketplace_agreements", "verify_marketplace_agreements",
      "activate_marketplace_merchants", "terminate_marketplace_agreements",
    ], service, { scopeType: "global", scopeId: "*" });
    const merchantId = new URL(request.url).searchParams.get("merchantId") ?? "";
    if (!UUID_PATTERN.test(merchantId)) {
      return badRequestResponse("A valid merchant ID is required.", { requestId: context.requestId });
    }
    const merchantResult = await service.from("marketplace_merchants")
      .select("id,merchant_reference,legal_business_name,public_display_name,verification_status,verification_level,agreement_status,merchant_status")
      .eq("id", merchantId).maybeSingle();
    if (merchantResult.error) throw new Error("The merchant agreement profile could not be loaded.");
    if (!merchantResult.data) return badRequestResponse("The merchant was not found.", { requestId: context.requestId });

    const agreementResult = await service.from("marketplace_merchant_agreements")
      .select("id,merchant_id,agreement_reference,agreement_version,template_reference,agreement_status,issued_document_path,issued_document_original_file_name,issued_document_sha256,issued_document_size_bytes,issued_by_admin_user_id,issued_at,expires_at,signed_document_path,signed_document_original_file_name,signed_document_sha256,signed_document_size_bytes,signer_full_name,signer_title,signer_email,signer_authority_confirmed,signed_on,signed_copy_uploaded_by_admin_user_id,signed_copy_received_at,verified_by_admin_user_id,verified_at,verification_note,expired_at,terminated_at,termination_note")
      .eq("merchant_id", merchantId).order("issued_at", { ascending: false }).limit(20);
    if (agreementResult.error) throw new Error("Merchant agreements could not be loaded.");
    const pilotResult = await service.from("marketplace_merchant_pilot_acceptances")
      .select("id,acceptance_reference,terms_version,contact_name,contact_title,contact_email,contact_phone,acceptance_channel,evidence_reference,identity_check_method,identity_check_note,accepted_by_admin_user_id,accepted_at,review_due_at,revoked_at,revocation_reason")
      .eq("merchant_id", merchantId).order("accepted_at", { ascending: false }).limit(1).maybeSingle();
    if (pilotResult.error) throw new Error("Merchant pilot acceptance could not be loaded.");

    const agreements = [];
    for (const item of agreementResult.data ?? []) {
      const issued = await service.storage.from(BUCKET).createSignedUrl(item.issued_document_path, 60, { download: item.issued_document_original_file_name });
      const signed = item.signed_document_path
        ? await service.storage.from(BUCKET).createSignedUrl(item.signed_document_path, 60, { download: item.signed_document_original_file_name })
        : null;
      agreements.push({
        id: item.id,
        reference: item.agreement_reference,
        version: item.agreement_version,
        templateReference: item.template_reference,
        status: item.agreement_status,
        issuedAt: item.issued_at,
        expiresAt: item.expires_at,
        issuedBy: item.issued_by_admin_user_id,
        issuedFileName: item.issued_document_original_file_name,
        issuedDownloadUrl: issued.error ? null : issued.data?.signedUrl ?? null,
        signerName: item.signer_full_name,
        signerTitle: item.signer_title,
        signerEmail: item.signer_email,
        signedOn: item.signed_on,
        signedCopyReceivedAt: item.signed_copy_received_at,
        signedCopyUploadedBy: item.signed_copy_uploaded_by_admin_user_id,
        signedFileName: item.signed_document_original_file_name,
        signedDownloadUrl: signed?.error ? null : signed?.data?.signedUrl ?? null,
        verifiedBy: item.verified_by_admin_user_id,
        verifiedAt: item.verified_at,
        verificationNote: item.verification_note,
        expiredAt: item.expired_at,
        terminatedAt: item.terminated_at,
        terminationNote: item.termination_note,
      });
    }

    return successResponse({
      merchant: {
        id: merchantResult.data.id,
        reference: merchantResult.data.merchant_reference,
        legalName: merchantResult.data.legal_business_name,
        displayName: merchantResult.data.public_display_name,
        verificationStatus: merchantResult.data.verification_status,
        verificationLevel: merchantResult.data.verification_level,
        agreementStatus: merchantResult.data.agreement_status,
        merchantStatus: merchantResult.data.merchant_status,
      },
      agreements,
      pilotAcceptance: pilotResult.data ? {
        id: pilotResult.data.id, reference: pilotResult.data.acceptance_reference,
        termsVersion: pilotResult.data.terms_version, contactName: pilotResult.data.contact_name,
        contactTitle: pilotResult.data.contact_title, contactEmail: pilotResult.data.contact_email,
        contactPhone: pilotResult.data.contact_phone, channel: pilotResult.data.acceptance_channel,
        evidenceReference: pilotResult.data.evidence_reference, identityCheckMethod: pilotResult.data.identity_check_method,
        identityCheckNote: pilotResult.data.identity_check_note, acceptedBy: pilotResult.data.accepted_by_admin_user_id,
        acceptedAt: pilotResult.data.accepted_at, reviewDueAt: pilotResult.data.review_due_at, revokedAt: pilotResult.data.revoked_at, revocationReason: pilotResult.data.revocation_reason,
      } : null,
      capabilities: {
        canManage: authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace_agreements"),
        canVerify: authorization.isSuperAdmin || authorization.permissions.includes("verify_marketplace_agreements"),
        canActivate: authorization.isSuperAdmin || authorization.permissions.includes("activate_marketplace_merchants"),
        canTerminate: authorization.isSuperAdmin || authorization.permissions.includes("terminate_marketplace_agreements"),
      },
      privateLinksExpireInSeconds: 60,
    }, "Merchant agreement lifecycle loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const action = request.headers.get("X-Rewario-Action") ?? "";
  if (action === "upload-issued" || action === "upload-signed") {
    await requirePermission(user.id, "manage_marketplace_agreements", service, { scopeType: "global", scopeId: "*" });
    return await uploadDocument(request, context, { user, service, authorization, roleSnapshot },
      action === "upload-issued" ? "issued_document" : "signed_copy");
  }

  if (action !== "record-pilot-acceptance" && action !== "revoke-pilot-acceptance" && action !== "verify-signed" && action !== "activate" && action !== "expire" && action !== "terminate") {
    return badRequestResponse("Choose a supported agreement action.", { requestId: context.requestId });
  }
  if ((request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    return badRequestResponse("Agreement actions must use application/json.", { requestId: context.requestId });
  }
  let raw: string;
  try { raw = await readJsonBodyBounded(request, 4096); }
  catch (error) { return badRequestResponse(error instanceof Error ? error.message : "The agreement request could not be read.", { requestId: context.requestId }); }
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return badRequestResponse("A valid JSON agreement request is required.", { requestId: context.requestId }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequestResponse("The agreement request is invalid.", { requestId: context.requestId });
  const value = body as Record<string, unknown>;

  if (action === "record-pilot-acceptance") {
    await requirePermission(user.id, "manage_marketplace_agreements", service, { scopeType: "global", scopeId: "*" });
    const allowed = ["merchantId","termsConfirmed","contactName","contactTitle","contactEmail","contactPhone","acceptanceChannel","evidenceReference","identityCheckMethod","identityCheckNote"];
    if (Object.keys(value).some((key) => !allowed.includes(key)) ||
        typeof value.merchantId !== "string" || !UUID_PATTERN.test(value.merchantId) || value.termsConfirmed !== true ||
        typeof value.contactName !== "string" || value.contactName.trim().length < 2 ||
        (value.contactTitle !== undefined && value.contactTitle !== null && typeof value.contactTitle !== "string") ||
        (value.contactEmail !== undefined && value.contactEmail !== null && value.contactEmail !== "" &&
          (typeof value.contactEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.contactEmail.trim()))) ||
        (value.contactPhone !== undefined && value.contactPhone !== null && value.contactPhone !== "" && typeof value.contactPhone !== "string") ||
        (!value.contactEmail && !value.contactPhone) ||
        !["email","whatsapp","phone","in_person","web_form"].includes(String(value.acceptanceChannel)) ||
        !["phone","email","website","in_person","known_referral","basic_document"].includes(String(value.identityCheckMethod)) ||
        typeof value.identityCheckNote !== "string" || value.identityCheckNote.trim().length < 10 ||
        (value.evidenceReference !== undefined && value.evidenceReference !== null && typeof value.evidenceReference !== "string")) {
      return badRequestResponse("Provide the merchant contact, recorded acceptance channel and proportionate identity-check details.", { requestId: context.requestId });
    }
    const result = await service.rpc("record_marketplace_merchant_pilot_acceptance", {
      p_admin_user_id: user.id, p_admin_role_snapshot: roleSnapshot, p_merchant_id: value.merchantId,
      p_terms_version: "rewario-pilot-terms-v1", p_contact_name: value.contactName.trim(),
      p_contact_title: typeof value.contactTitle === "string" ? value.contactTitle.trim() : null,
      p_contact_email: typeof value.contactEmail === "string" ? value.contactEmail.trim().toLowerCase() : null,
      p_contact_phone: typeof value.contactPhone === "string" ? value.contactPhone.trim() : null,
      p_acceptance_channel: value.acceptanceChannel, p_evidence_reference: typeof value.evidenceReference === "string" ? value.evidenceReference.trim() : null,
      p_identity_check_method: value.identityCheckMethod, p_identity_check_note: value.identityCheckNote.trim(),
      p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "42501") return forbiddenResponse("You are not authorised to record pilot participation.", { requestId: context.requestId });
      if (result.error.code === "23505") return conflictResponse("An active pilot acceptance already exists for this merchant.", { requestId: context.requestId });
      if (result.error.code === "22023") return badRequestResponse("The merchant is not eligible for pilot participation or the acceptance details are invalid.", { requestId: context.requestId });
      throw new Error("Merchant pilot acceptance could not be recorded.");
    }
    return successResponse(firstRecord(result.data), "Merchant pilot participation recorded. Basic verification is distinguished from standard verification; a separate administrator must activate the merchant.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (action === "revoke-pilot-acceptance") {
    await requirePermission(user.id, "manage_marketplace_agreements", service, { scopeType: "global", scopeId: "*" });
    if (Object.keys(value).some(key => !["acceptanceId","note"].includes(key)) ||
        typeof value.acceptanceId !== "string" || !UUID_PATTERN.test(value.acceptanceId) ||
        typeof value.note !== "string" || value.note.trim().length < 10 || value.note.trim().length > 1000) {
      return badRequestResponse("A pilot acceptance ID and progression reason are required.", { requestId: context.requestId });
    }
    const result = await service.rpc("revoke_marketplace_merchant_pilot_acceptance", {
      p_admin_user_id: user.id, p_admin_role_snapshot: roleSnapshot,
      p_acceptance_id: value.acceptanceId, p_reason: value.note.trim(), p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "42501") return forbiddenResponse("You are not authorised to progress this merchant.", { requestId: context.requestId });
      if (result.error.code === "22023") return badRequestResponse("The pilot acceptance is no longer active or the reason is invalid.", { requestId: context.requestId });
      throw new Error("The merchant could not be moved to standard onboarding.");
    }
    return successResponse(firstRecord(result.data), "Pilot acceptance revoked. The merchant is now inactive/pending and may proceed through standard verification and agreement checks.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (action === "verify-signed") {
    await requirePermission(user.id, "verify_marketplace_agreements", service, { scopeType: "global", scopeId: "*" });
    if (Object.keys(value).some((key) => !["agreementId", "note"].includes(key)) ||
        typeof value.agreementId !== "string" || !UUID_PATTERN.test(value.agreementId) ||
        typeof value.note !== "string" || value.note.trim().length < 10 || value.note.trim().length > 1000) {
      return badRequestResponse("The signed agreement verification fields are invalid.", { requestId: context.requestId });
    }
    const result = await service.rpc("verify_marketplace_merchant_signed_agreement", {
      p_checker_admin_user_id: user.id,
      p_admin_role_snapshot: roleSnapshot,
      p_agreement_id: value.agreementId,
      p_verification_note: value.note.trim(),
      p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "42501") return forbiddenResponse("The issuer or signed-copy uploader cannot verify this agreement.", { requestId: context.requestId });
      if (result.error.code === "22023") return badRequestResponse("The agreement is no longer eligible for independent verification.", { requestId: context.requestId });
      throw new Error("The signed agreement could not be verified.");
    }
    const record = firstRecord(result.data);
    if (!record || typeof record.agreement_id !== "string") throw new Error("Agreement verification returned an invalid result.");
    return successResponse(record, "Signed agreement independently verified. Merchant activation remains a separate action.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (action === "activate") {
    await requirePermission(user.id, "activate_marketplace_merchants", service, { scopeType: "global", scopeId: "*" });
    if (Object.keys(value).some((key) => key !== "merchantId") ||
        typeof value.merchantId !== "string" || !UUID_PATTERN.test(value.merchantId)) {
      return badRequestResponse("A valid merchant ID is required for activation.", { requestId: context.requestId });
    }
    const result = await service.rpc("activate_marketplace_merchant_atomic", {
      p_admin_user_id: user.id,
      p_admin_role_snapshot: roleSnapshot,
      p_merchant_id: value.merchantId,
      p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "42501") return forbiddenResponse("The agreement issuer or signed-copy uploader cannot activate this merchant.", { requestId: context.requestId });
      if (result.error.code === "22023") return badRequestResponse("The merchant has not passed every activation gate.", { requestId: context.requestId });
      throw new Error("Merchant activation could not be completed.");
    }
    const record = firstRecord(result.data);
    if (!record || typeof record.merchant_id !== "string") throw new Error("Merchant activation returned an invalid result.");
    return successResponse(record, "Merchant activated after independent verification and signed-agreement checks.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (action === "expire") {
    await requirePermission(user.id, "manage_marketplace_agreements", service, { scopeType: "global", scopeId: "*" });
    if (Object.keys(value).some((key) => key !== "agreementId") ||
        typeof value.agreementId !== "string" || !UUID_PATTERN.test(value.agreementId)) {
      return badRequestResponse("A valid agreement ID is required.", { requestId: context.requestId });
    }
    const result = await service.rpc("expire_marketplace_merchant_agreement_atomic", {
      p_admin_user_id: user.id, p_admin_role_snapshot: roleSnapshot,
      p_agreement_id: value.agreementId, p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "22023") return badRequestResponse("Only an agreement whose expiry date has passed can be expired.", { requestId: context.requestId });
      throw new Error("The agreement could not be expired.");
    }
    return successResponse(firstRecord(result.data), "Expired agreement and disabled merchant activation.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  await requirePermission(user.id, "terminate_marketplace_agreements", service, { scopeType: "global", scopeId: "*" });
  if (Object.keys(value).some((key) => !["agreementId", "note"].includes(key)) ||
      typeof value.agreementId !== "string" || !UUID_PATTERN.test(value.agreementId) ||
      typeof value.note !== "string" || value.note.trim().length < 10 || value.note.trim().length > 1000) {
    return badRequestResponse("A valid agreement ID and termination reason are required.", { requestId: context.requestId });
  }
  const terminated = await service.rpc("terminate_marketplace_merchant_agreement_atomic", {
    p_admin_user_id: user.id, p_admin_role_snapshot: roleSnapshot,
    p_agreement_id: value.agreementId, p_termination_note: value.note.trim(),
    p_request_id: context.requestId,
  });
  if (terminated.error) {
    if (terminated.error.code === "22023") return badRequestResponse("The agreement is no longer eligible for termination.", { requestId: context.requestId });
    throw new Error("The agreement could not be terminated.");
  }
  return successResponse(firstRecord(terminated.data), "Agreement terminated and merchant access disabled.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-merchant-agreements", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
