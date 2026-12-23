import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { buildMediaStoragePath } from "../_shared/media.ts";
import { sanitizeRecipientPortrait } from "../_shared/recipient-portrait-sanitizer.ts";

const BUCKET = "rewario-recipient-portraits-private";
const BATCH_LIMIT = 1;

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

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

Deno.serve(async (request) => {
  if (request.method !== "POST") return response(405, { success: false, message: "Method not allowed." });
  const expected = Deno.env.get("RECIPIENT_PORTRAIT_WORKER_SECRET")?.trim() ?? "";
  const supplied = request.headers.get("x-rewario-portrait-worker")?.trim() ?? "";
  if (!await secretMatches(supplied, expected)) return response(401, { success: false, message: "Not authorised." });

  const service = createSupabaseServiceRoleClient();
  const queued = await service.from("media_processing_jobs")
    .select("id,media_id,attempts,max_attempts")
    .eq("job_type", "sanitize_image").eq("status", "queued")
    .lt("attempts", 3).order("created_at", { ascending: true }).limit(BATCH_LIMIT);
  if (queued.error) return response(500, { success: false, message: "Portrait queue could not be checked." });
  const candidate = queued.data?.[0];
  if (!candidate) return response(200, { success: true, data: { processed: 0, message: "No portrait jobs are waiting." } });

  // The conditional update is the job claim. Concurrent workers can read the
  // same candidate, but only one can move it from queued to processing.
  const claim = await service.from("media_processing_jobs")
    .update({ status: "processing", started_at: new Date().toISOString(), attempts: Number(candidate.attempts) + 1 })
    .eq("id", candidate.id).eq("status", "queued").select("id,media_id").maybeSingle();
  if (claim.error) return response(500, { success: false, message: "Portrait job could not be claimed." });
  if (!claim.data) return response(200, { success: true, data: { processed: 0, message: "Another worker claimed the waiting job." } });

  const jobId = claim.data.id;
  const mediaId = claim.data.media_id;
  const assetResult = await service.from("media_assets")
    .select("id,owner_user_id,storage_bucket,storage_path,mime_type,file_size_bytes,metadata,processing_status,purpose")
    .eq("id", mediaId).maybeSingle();
  const asset = assetResult.data;
  if (assetResult.error || !asset || asset.storage_bucket !== BUCKET ||
      asset.purpose !== "recipient_portrait" || asset.processing_status !== "processing" ||
      typeof asset.storage_path !== "string" || asset.storage_path.startsWith("http")) {
    await service.from("media_processing_jobs").update({ status: "failed", error_message: "Portrait source metadata is invalid.", completed_at: new Date().toISOString() }).eq("id", jobId);
    return response(422, { success: false, message: "Portrait source is not eligible for sanitisation." });
  }

  const sourcePath = asset.storage_path;
  const downloaded = await service.storage.from(BUCKET).download(sourcePath);
  if (downloaded.error || !downloaded.data) {
    await service.from("media_processing_jobs").update({ status: "failed", error_message: "Portrait source could not be read.", completed_at: new Date().toISOString() }).eq("id", jobId);
    return response(500, { success: false, message: "Portrait source could not be read." });
  }

  let sanitised;
  try {
    const source = new Uint8Array(await downloaded.data.arrayBuffer());
    if (source.byteLength !== Number(asset.file_size_bytes)) throw new Error("Uploaded portrait size does not match its recorded size.");
    sanitised = await sanitizeRecipientPortrait(source, String(asset.mime_type));
  } catch (error) {
    await service.storage.from(BUCKET).remove([sourcePath]);
    await service.from("media_assets").update({
      processing_status: "rejected", moderation_status: "rejected", privacy_status: "deleted",
      deleted_at: new Date().toISOString(), deletion_reason: "portrait_sanitisation_rejected",
      metadata: { ...asset.metadata, sanitisation_error_code: "invalid_or_unsafe_image" },
    }).eq("id", mediaId);
    await service.from("media_attachments").update({ is_active: false, detached_at: new Date().toISOString() })
      .eq("media_id", mediaId).eq("is_active", true);
    await service.from("media_processing_jobs").update({
      status: "failed", error_message: "Portrait failed safe image decoding or re-encoding.", completed_at: new Date().toISOString(),
    }).eq("id", jobId);
    return response(422, { success: false, message: "This photo could not pass Rewario's image safety checks." });
  }

  const contextId = String(asset.metadata?.context_id ?? "");
  const derivativePath = buildMediaStoragePath({
    area: "portraits-sanitized",
    ownerId: asset.owner_user_id,
    resourceId: contextId,
    mediaId,
    extension: "webp",
  });
  const uploaded = await service.storage.from(BUCKET).upload(derivativePath, sanitised.bytes, {
    contentType: "image/webp", cacheControl: "0", upsert: false,
  });
  if (uploaded.error) {
    await service.from("media_processing_jobs").update({
      status: "failed", error_message: "Sanitised derivative could not be stored.", completed_at: new Date().toISOString(),
    }).eq("id", jobId);
    return response(500, { success: false, message: "Sanitised photo could not be stored." });
  }

  const metadata = {
    ...asset.metadata,
    sanitisation_state: "complete",
    sanitised_at: new Date().toISOString(),
    quarantined_source_path: sourcePath,
    derivative_format: "webp",
    derivative_width: sanitised.width,
    derivative_height: sanitised.height,
    source_width: sanitised.sourceWidth,
    source_height: sanitised.sourceHeight,
    derivative_checksum_sha256: sanitised.checksumSha256,
    moderation_required: true,
  };
  const updated = await service.from("media_assets").update({
    storage_path: derivativePath,
    mime_type: "image/webp",
    file_extension: "webp",
    file_size_bytes: sanitised.bytes.byteLength,
    width: sanitised.width,
    height: sanitised.height,
    checksum_sha256: sanitised.checksumSha256,
    processing_status: "ready",
    moderation_status: "pending",
    privacy_status: "private",
    metadata,
  }).eq("id", mediaId).eq("processing_status", "processing").select("id").maybeSingle();
  if (updated.error || !updated.data) {
    await service.storage.from(BUCKET).remove([derivativePath]);
    await service.from("media_processing_jobs").update({
      status: "failed", error_message: "Sanitised metadata could not be committed.", completed_at: new Date().toISOString(),
    }).eq("id", jobId);
    return response(500, { success: false, message: "Sanitised photo could not be finalised." });
  }

  const moderation = await service.from("media_processing_jobs").insert({
    media_id: mediaId, job_type: "moderation_scan", status: "queued", max_attempts: 3,
    input_metadata: { review_required: true, source: "recipient_portrait_sanitiser" },
  });
  if (moderation.error) {
    await service.from("media_assets").update({ moderation_status: "pending", metadata: { ...metadata, moderation_queue_error: true } }).eq("id", mediaId);
  }
  await service.from("media_processing_jobs").update({
    status: "completed", output_metadata: {
      format: "image/webp", width: sanitised.width, height: sanitised.height,
      bytes: sanitised.bytes.byteLength, source_removed_from_derivative: true,
    }, completed_at: new Date().toISOString(),
  }).eq("id", jobId);

  return response(200, {
    success: true,
    data: { media_id: mediaId, status: "ready_for_moderation", width: sanitised.width, height: sanitised.height },
    message: "Photo sanitised. It remains private until moderation and approval are complete.",
  });
});
