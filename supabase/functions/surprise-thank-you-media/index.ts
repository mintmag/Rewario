/**
 * Guest Thank You voice/video upload to private object storage.
 * A valid active card token is required; no account or public bucket access.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { successResponse, notFoundResponse, conflictResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "surprise-guest-thank-you-media", limit: 8, windowSeconds: 900 };
const TOKEN_POLICY: RateLimitPolicy = { name: "surprise-guest-thank-you-media-token", limit: 6, windowSeconds: 900 };
const BUCKET = "rewario-surprise-thank-you-private";
const REFERENCE = /^RWTH[A-F0-9]{16}$/;
const TOKEN = /^[A-Za-z0-9_-]{40,64}$/;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_VIDEO_BYTES = 24 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_VIDEO_BYTES + 256 * 1024;

function mimeBase(value: string): string { return value.toLowerCase().split(";")[0].trim(); }
function validSignature(bytes: Uint8Array, mime: string): boolean {
  if (mime === "audio/webm" || mime === "video/webm") {
    return bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  }
  if (mime === "audio/mp4" || mime === "video/mp4") {
    return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp";
  }
  return false;
}
async function ensureBucket(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const listed = await service.storage.listBuckets();
  if (listed.error) throw new Error("Private Thank You media storage could not be checked.");
  const existing = listed.data.find((item) => item.name === BUCKET);
  if (existing) {
    if (existing.public === true) throw new Error("Thank You media storage must remain private.");
    return;
  }
  const created = await service.storage.createBucket(BUCKET, {
    public: false, fileSizeLimit: MAX_VIDEO_BYTES,
    allowedMimeTypes: ["audio/webm", "audio/mp4", "video/webm", "video/mp4"],
  });
  if (created.error && !/already exists|duplicate/i.test(created.error.message)) throw new Error("Private Thank You media storage is unavailable.");
}

const handler = createEdgeHandler(async (request, context) => {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_REQUEST_BYTES) {
    return new Response(JSON.stringify({ success: false, message: "This recording exceeds the upload size limit." }), {
      status: 413, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const form = await request.formData();
  const reference = String(form.get("reference") ?? "").trim().toUpperCase();
  const token = String(form.get("token") ?? "").trim();
  const mediaKind = String(form.get("media_kind") ?? "");
  const duration = Number(form.get("duration_seconds"));
  const file = form.get("file");
  if (!REFERENCE.test(reference) || !TOKEN.test(token) ||
      !["voice", "video"].includes(mediaKind) || !(file instanceof File) ||
      !Number.isFinite(duration) || duration <= 0 || duration > 30) {
    return new Response(JSON.stringify({ success: false, message: "A valid 30-second voice or video recording is required." }), {
      status: 400, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const mime = mimeBase(file.type);
  const isVoice = mediaKind === "voice";
  const allowed = isVoice ? ["audio/webm", "audio/mp4"] : ["video/webm", "video/mp4"];
  const limit = isVoice ? MAX_AUDIO_BYTES : MAX_VIDEO_BYTES;
  if (!allowed.includes(mime) || file.size < 16 || file.size > limit) {
    return new Response(JSON.stringify({ success: false, message: "This recording format or file size is not supported." }), {
      status: 415, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({ policy: POLICY, identifier: getRequestIpIdentifier(request) + ":thank-you-media", store: limiter });
  const tokenHash = await sha256Hex(token);
  await requireRateLimit({ policy: TOKEN_POLICY, identifier: tokenHash, store: limiter });
  const access = await service.from("surprise_thank_you_access")
    .select("id,activated_at,revoked_at")
    .eq("access_reference", reference).eq("access_token_hash", tokenHash).maybeSingle();
  if (access.error || !access.data || !access.data.activated_at || access.data.revoked_at) {
    return notFoundResponse("This Thank You link is not active.", { requestId: context.requestId });
  }
  const opened = await service.rpc("open_surprise_thank_you", { p_access_id: access.data.id });
  const accessState = Array.isArray(opened.data) ? opened.data[0] : opened.data;
  if (opened.error || !accessState || accessState.has_response ||
      !accessState.response_expires_at || Date.parse(accessState.response_expires_at) <= Date.now()) {
    return conflictResponse("This Thank You response is already closed.", { requestId: context.requestId });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!validSignature(bytes, mime)) {
    return new Response(JSON.stringify({ success: false, message: "The recording file did not pass media validation." }), {
      status: 415, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  await ensureBucket(service);
  const extension = mime === "audio/mp4" || mime === "video/mp4" ? "mp4" : "webm";
  const objectReference = access.data.id + "/" + mediaKind + "/" + crypto.randomUUID() + "." + extension;
  const uploaded = await service.storage.from(BUCKET).upload(objectReference, bytes, {
    contentType: mime, cacheControl: "0", upsert: false,
  });
  if (uploaded.error) throw new Error("Your private recording could not be saved.");
  return successResponse({
    media_kind: mediaKind,
    object_reference: objectReference,
    duration_seconds: Math.round(duration * 100) / 100,
    mime_type: mime,
  }, "Your private recording is ready to include with your Thank You.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "surprise-thank-you-media", allowedMethods: ["POST"] });

Deno.serve(handler);
