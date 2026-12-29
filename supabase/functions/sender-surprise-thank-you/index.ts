/**
 * Sender-only view of a private Thank You received for a physical Surprise.
 * Ownership is checked against surprise_orders.sender_user_id on every read.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { successResponse, notFoundResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "sender-surprise-thank-you-read", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BUCKET = "rewario-surprise-thank-you-private";

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 2048);
  const orderId = typeof body.order_id === "string" ? body.order_id.trim() : "";
  if (!UUID.test(orderId)) throw new ValidationError("Open a valid Surprise Thank You notification.", [
    { path: "order_id", message: "A valid Surprise order is required." },
  ]);

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });
  const order = await service.from("surprise_orders")
    .select("id,sender_user_id,order_status")
    .eq("id", orderId).eq("sender_user_id", user.id).maybeSingle();
  if (order.error || !order.data || order.data.order_status !== "delivered") {
    return notFoundResponse("This Thank You is not available in your account.", { requestId: context.requestId });
  }

  const access = await service.from("surprise_thank_you_access")
    .select("id,access_reference,activated_at,revoked_at")
    .eq("surprise_order_id", orderId).maybeSingle();
  if (access.error || !access.data || !access.data.activated_at || access.data.revoked_at) {
    return notFoundResponse("This Thank You is not available in your account.", { requestId: context.requestId });
  }
  const response = await service.from("surprise_thank_you_responses")
    .select("message_text,voice_object_reference,voice_duration_seconds,video_object_reference,video_duration_seconds,submitted_at")
    .eq("access_id", access.data.id).maybeSingle();
  if (response.error || !response.data) {
    return notFoundResponse("The recipient has not sent a Thank You for this Surprise.", { requestId: context.requestId });
  }

  let voiceUrl: string | null = null;
  let videoUrl: string | null = null;
  if (response.data.voice_object_reference &&
      response.data.voice_object_reference.startsWith(access.data.id + "/voice/")) {
    const signed = await service.storage.from(BUCKET).createSignedUrl(response.data.voice_object_reference, 600);
    if (!signed.error && signed.data?.signedUrl) voiceUrl = signed.data.signedUrl;
  }
  if (response.data.video_object_reference &&
      response.data.video_object_reference.startsWith(access.data.id + "/video/")) {
    const signed = await service.storage.from(BUCKET).createSignedUrl(response.data.video_object_reference, 600);
    if (!signed.error && signed.data?.signedUrl) videoUrl = signed.data.signedUrl;
  }

  return successResponse({
    order_id: orderId,
    message_text: response.data.message_text,
    submitted_at: response.data.submitted_at,
    voice_url: voiceUrl,
    voice_duration_seconds: response.data.voice_duration_seconds,
    video_url: videoUrl,
    video_duration_seconds: response.data.video_duration_seconds,
  }, "Your recipient's private Thank You is ready.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "sender-surprise-thank-you", allowedMethods: ["POST"] });

Deno.serve(handler);
