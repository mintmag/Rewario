/**
 * Re-reads a private production PDF and verifies its actual bytes against
 * the immutable registered SHA-256 digest. Digest mismatches are quarantined.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, jsonResponse } from "../_shared/response.ts";

const BUCKET = "rewario-physical-card-production-private";
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;

async function sha256(bytes: Uint8Array): Promise<string> {
  const stableBytes = new Uint8Array(bytes.byteLength);
  stableBytes.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", stableBytes.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "verify_physical_card_production_artifacts", service, {
    scopeType: "global", scopeId: "*",
  });

  const body = await parseJsonRequest(request, 2048);
  if (!body || Object.keys(body).some((key) => key !== "artifact_id") ||
      typeof body.artifact_id !== "string" || !UUID.test(body.artifact_id)) {
    throw new ValidationError("The integrity verification request is invalid.", [
      { path: "artifact_id", message: "Provide a valid production artifact identifier." },
    ]);
  }

  const artifactResult = await service.from("surprise_print_production_artifacts")
    .select("id,pdf_sha256,storage_bucket,storage_object_path")
    .eq("id", body.artifact_id).maybeSingle();
  if (artifactResult.error) throw new Error("The registered production artifact could not be checked.");
  const artifact = artifactResult.data as {
    id: string; pdf_sha256: string; storage_bucket: string; storage_object_path: string;
  } | null;
  if (!artifact || artifact.storage_bucket !== BUCKET || !HASH.test(artifact.pdf_sha256)) {
    return conflictResponse("This production artifact is unavailable for integrity verification.", {
      requestId: context.requestId,
    });
  }

  const download = await service.storage.from(BUCKET).download(artifact.storage_object_path);
  if (download.error || !download.data) {
    throw new Error("The private production PDF could not be retrieved for integrity verification.");
  }
  if (download.data.size < 16 || download.data.size > MAX_PDF_BYTES) {
    throw new Error("The stored production PDF has an invalid size and requires investigation.");
  }

  const bytes = new Uint8Array(await download.data.arrayBuffer());
  const observedHash = await sha256(bytes);
  const recorded = await service.rpc("record_physical_card_production_artifact_integrity_check", {
    p_staff_user_id: user.id,
    p_artifact_id: artifact.id,
    p_observed_sha256: observedHash,
    p_request_id: context.requestId,
  });
  if (recorded.error) {
    if (["42501", "P0002"].includes(recorded.error.code ?? "")) {
      return conflictResponse("This artifact is unavailable for your account or is no longer accessible.", {
        requestId: context.requestId,
      });
    }
    throw new Error("The production artifact integrity result could not be recorded.");
  }

  const data = recorded.data as { integrity_status?: string; digest_match?: boolean };
  if (data.integrity_status !== "verified" || data.digest_match !== true) {
    return conflictResponse("Integrity mismatch detected. This production PDF is quarantined and must not be printed.", {
      requestId: context.requestId,
    });
  }
  return jsonResponse({
    success: true,
    data: recorded.data,
    integrity_verified: true,
    print_dispatch_enabled: false,
  }, { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "verify-physical-card-production-artifact-integrity", allowedMethods: ["POST"] });

Deno.serve(handler);
