import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "list-sender-thank-you-responses", limit: 60, windowSeconds: 60 };
const BUCKET = "rewario-gift-media-private";
const SIGNED_URL_TTL_SECONDS = 300;

const handler = createEdgeHandler(async (request) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const result = await service.from("recipient_thank_you_responses")
    .select("recipient_display_name,response_type,message_text,media_asset_id,media_type,created_at,status")
    .eq("sender_user_id", user.id)
    .eq("status", "submitted")
    .order("created_at", { ascending: false })
    .limit(100);
  if (result.error) throw new Error("Your private thank-you inbox could not be loaded.");

  const responses = [];
  for (const response of result.data ?? []) {
    let mediaUrl: string | null = null;
    let mediaStatus: string | null = null;
    if (typeof response.media_asset_id === "string") {
      const asset = await service.from("media_assets")
        .select("storage_bucket,storage_path,media_type,processing_status,moderation_status,privacy_status")
        .eq("id", response.media_asset_id)
        .eq("owner_user_id", user.id)
        .maybeSingle();
      if (!asset.error && asset.data) {
        mediaStatus = String(asset.data.processing_status ?? "unavailable");
        if (asset.data.storage_bucket === BUCKET && asset.data.processing_status === "uploaded" &&
            asset.data.privacy_status === "private" && typeof asset.data.storage_path === "string") {
          const signed = await service.storage.from(BUCKET).createSignedUrl(asset.data.storage_path, SIGNED_URL_TTL_SECONDS);
          if (!signed.error && signed.data?.signedUrl) mediaUrl = signed.data.signedUrl;
        }
      }
    }
    responses.push({
      recipient_display_name: response.recipient_display_name,
      response_type: response.response_type,
      message_text: response.message_text,
      created_at: response.created_at,
      media_type: response.media_type,
      media_url: mediaUrl,
      media_status: mediaStatus,
    });
  }

  return successResponse({ responses });
}, {
  functionName: "list-sender-thank-you-responses",
  allowedMethods: ["GET", "POST"],
});

Deno.serve(handler);
