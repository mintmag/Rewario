import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";

const BUCKET = "rewario-gift-media-private";
const BATCH_SIZE = 100;

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function matchesSecret(supplied: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return response(405, { success: false, message: "Method not allowed." });
  const expected = Deno.env.get("MEDIA_CLEANUP_SECRET")?.trim() ?? "";
  const supplied = request.headers.get("x-rewario-media-cleanup")?.trim() ?? "";
  if (!expected || supplied.length < 32 || !await matchesSecret(supplied, expected)) {
    return response(401, { success: false, message: "Not authorised." });
  }

  const service = createSupabaseServiceRoleClient();
  const now = new Date().toISOString();
  const expired = await service.from("media_assets")
    .select("id,storage_bucket,storage_path")
    .eq("processing_status", "upload_pending")
    .not("expires_at", "is", null)
    .lte("expires_at", now)
    .limit(BATCH_SIZE);
  if (expired.error) return response(500, { success: false, message: "Expired uploads could not be checked." });

  let deleted = 0;
  let skipped = 0;
  for (const asset of expired.data ?? []) {
    const attachment = await service.from("media_attachments")
      .select("id")
      .eq("media_id", asset.id)
      .eq("is_active", true)
      .limit(1);
    if (attachment.error || (attachment.data?.length ?? 0) > 0) {
      skipped++;
      continue;
    }

    if (asset.storage_bucket !== BUCKET || typeof asset.storage_path !== "string" ||
        asset.storage_path.startsWith("http")) {
      skipped++;
      continue;
    }

    const removed = await service.storage.from(BUCKET).remove([asset.storage_path]);
    if (removed.error) {
      skipped++;
      continue;
    }

    // Expire the upload session first. If this update fails, leave the asset
    // pending so a later run can safely retry the complete cleanup operation.
    const sessionUpdate = await service.from("media_upload_sessions")
      .update({ status: "expired", failure_reason: "upload_expired" })
      .eq("media_id", asset.id)
      .eq("status", "created");
    if (sessionUpdate.error) {
      skipped++;
      continue;
    }

    // Storage removal is idempotent for an already-absent object. If the
    // metadata update fails, the pending asset remains eligible for retry.
    const updated = await service.from("media_assets")
      .update({
        processing_status: "deleted",
        privacy_status: "deleted",
        deleted_at: now,
        deletion_reason: "expired_incomplete_upload",
      })
      .eq("id", asset.id)
      .eq("processing_status", "upload_pending");
    if (updated.error) {
      skipped++;
      continue;
    }
    deleted++;
  }

  return response(200, {
    success: true,
    data: { examined: expired.data?.length ?? 0, deleted, skipped, batch_limit: BATCH_SIZE },
  });
});
