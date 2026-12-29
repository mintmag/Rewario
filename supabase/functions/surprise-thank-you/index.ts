/**
 * Guest recipient Thank You access for delivered Rewario Surprises.
 * The card token is high-entropy, stable per order and stored only as a hash.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse, conflictResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "surprise-guest-thank-you", limit: 20, windowSeconds: 900 };
const TOKEN_POLICY: RateLimitPolicy = { name: "surprise-guest-thank-you-token", limit: 8, windowSeconds: 900 };
const MEDIA_BUCKET = "rewario-surprise-thank-you-private";
const REFERENCE = /^RWTH[A-F0-9]{16}$/;
const TOKEN = /^[A-Za-z0-9_-]{40,64}$/;

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 4096);
  const action = body.action;
  const reference = typeof body.reference === "string" ? body.reference.trim().toUpperCase() : "";
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (typeof action !== "string" || !["open", "submit"].includes(action) || !REFERENCE.test(reference) || !TOKEN.test(token)) {
    throw new ValidationError("This Thank You link is not valid. Check the link printed on your Rewario card.", [
      { path: "reference", message: "A valid card reference is required." },
      { path: "token", message: "A valid private access token is required." },
    ]);
  }

  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({ policy: POLICY, identifier: getRequestIpIdentifier(request) + ":thank-you", store: limiter });
  const tokenHash = await sha256Hex(token);
  await requireRateLimit({ policy: TOKEN_POLICY, identifier: tokenHash, store: limiter });
  const accessResult = await service.from("surprise_thank_you_access")
    .select("id,activated_at,revoked_at")
    .eq("access_reference", reference)
    .eq("access_token_hash", tokenHash)
    .maybeSingle();
  if (accessResult.error || !accessResult.data || !accessResult.data.activated_at || accessResult.data.revoked_at) {
    return notFoundResponse("This Thank You link is not active yet. It becomes available after the recipient's delivery is verified.", { requestId: context.requestId });
  }

  if (action === "open") {
    const opened = await service.rpc("open_surprise_thank_you", { p_access_id: accessResult.data.id });
    if (opened.error) throw new Error("Your Thank You page could not be opened securely.");
    const row = Array.isArray(opened.data) ? opened.data[0] : opened.data;
    if (!row) return notFoundResponse("This Thank You link is no longer available.", { requestId: context.requestId });
    return successResponse({
      reference,
      response_expires_at: row.response_expires_at,
      has_response: row.has_response === true,
      text_limit: 500,
      voice_limit_seconds: 30,
      video_limit_seconds: 30,
      supported_channels: ["text", "voice", "video"],
    }, row.has_response ? "Your Thank You has already been sent." : "You can send your Thank You within seven days of first opening this page.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  const message = typeof body.message_text === "string" ? body.message_text.normalize("NFC").trim() : "";
  const voiceReference = typeof body.voice_object_reference === "string" ? body.voice_object_reference.trim() : null;
  const videoReference = typeof body.video_object_reference === "string" ? body.video_object_reference.trim() : null;
  const voiceDuration = body.voice_duration_seconds === undefined || body.voice_duration_seconds === null ? null : Number(body.voice_duration_seconds);
  const videoDuration = body.video_duration_seconds === undefined || body.video_duration_seconds === null ? null : Number(body.video_duration_seconds);
  if ((!message && !voiceReference && !videoReference) || message.length > 500 ||
      (voiceReference && (voiceDuration === null || !Number.isFinite(voiceDuration) || voiceDuration <= 0 || voiceDuration > 30 ||
        !/^([0-9a-f-]{36})\.(webm|mp4)$/i.test(voiceReference.slice((accessResult.data.id + "/voice/").length)) || !voiceReference.startsWith(accessResult.data.id + "/voice/"))) ||
      (!voiceReference && voiceDuration !== null) ||
      (videoReference && (videoDuration === null || !Number.isFinite(videoDuration) || videoDuration <= 0 || videoDuration > 30 ||
        !/^([0-9a-f-]{36})\.(webm|mp4)$/i.test(videoReference.slice((accessResult.data.id + "/video/").length)) || !videoReference.startsWith(accessResult.data.id + "/video/"))) ||
      (!videoReference && videoDuration !== null)) {
    throw new ValidationError("Add a text, voice or video Thank You. Text is limited to 500 characters and recordings to 30 seconds.", [
      { path: "message", message: "Check your text and recording details." },
    ]);
  }
  const verifyObject = async (reference: string, kind: "voice" | "video") => {
    const prefix = accessResult.data.id + "/" + kind;
    const name = reference.slice(prefix.length + 1);
    const listed = await service.storage.from(MEDIA_BUCKET).list(prefix, { limit: 100 });
    if (listed.error || !listed.data.some((item) => item.name === name)) {
      throw new ValidationError("A selected recording could not be found in private storage.", [
        { path: kind, message: "Please record it again and retry." },
      ]);
    }
  };
  if (voiceReference) await verifyObject(voiceReference, "voice");
  if (videoReference) await verifyObject(videoReference, "video");
  const submitted = await service.rpc("submit_surprise_thank_you", {
    p_access_id: accessResult.data.id,
    p_message_text: message || null,
    p_voice_object_reference: voiceReference,
    p_voice_duration_seconds: voiceDuration,
    p_video_object_reference: videoReference,
    p_video_duration_seconds: videoDuration,
  });
  if (submitted.error) throw new Error("Your Thank You could not be sent securely.");
  if (submitted.data !== true) {
    return conflictResponse("This Thank You has already been sent or the seven-day response window has ended.", { requestId: context.requestId });
  }
  return successResponse({ submitted: true, reference }, "Your Thank You has been sent privately to the sender.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "surprise-thank-you", allowedMethods: ["POST"] });

Deno.serve(handler);
