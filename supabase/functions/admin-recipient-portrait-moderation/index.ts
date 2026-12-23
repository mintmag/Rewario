import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-recipient-portrait-moderation", limit: 60, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASONS = new Set(["appropriate","consent_unclear","identity_or_privacy_concern","inappropriate_content","image_quality","other"]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  await requirePermission(user.id, "review_recipient_portraits", service, { scopeType: "global", scopeId: "*" });

  if (request.method === "GET") {
    const url = new URL(request.url);
    const status = url.searchParams.get("status") ?? "pending";
    if (!["pending","approved","rejected"].includes(status)) {
      return badRequestResponse("Choose a valid moderation status.", { requestId: context.requestId });
    }
    const result = await service.from("media_assets")
      .select("id,owner_user_id,mime_type,file_size_bytes,width,height,checksum_sha256,processing_status,moderation_status,privacy_status,created_at,metadata")
      .eq("purpose","recipient_portrait")
      .eq("processing_status","ready")
      .eq("moderation_status",status)
      .eq("privacy_status", status === "rejected" ? "restricted" : "private")
      .order("created_at",{ascending:true})
      .limit(50);
    if (result.error) throw new Error("The portrait moderation queue could not be loaded.");
    return successResponse({
      items: (result.data ?? []).map((item) => ({
        id:item.id, ownerUserId:item.owner_user_id, mimeType:item.mime_type,
        sizeBytes:item.file_size_bytes, width:item.width, height:item.height,
        checksumSha256:item.checksum_sha256, processingStatus:item.processing_status,
        moderationStatus:item.moderation_status, privacyStatus:item.privacy_status,
        createdAt:item.created_at,
        presentationStyle: typeof item.metadata?.presentation_style === "string" ? item.metadata.presentation_style : "framed",
      })),
      previewAvailable:false,
      note:"No image URL or storage path is exposed. Approved portraits remain private until a separate audited access workflow is implemented.",
    }, "Portrait moderation queue loaded.", { requestId:context.requestId, cacheControl:"no-store" });
  }

  if ((request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    return badRequestResponse("Use application/json for moderation decisions.", { requestId:context.requestId });
  }
  let body: unknown;
  try { body = await request.json(); } catch {
    return badRequestResponse("A valid JSON moderation decision is required.", { requestId:context.requestId });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequestResponse("The moderation decision is invalid.", { requestId:context.requestId });
  }
  const value = body as Record<string,unknown>;
  if (Object.keys(value).some((key)=>!["mediaId","decision","reasonCode","note"].includes(key)) ||
      typeof value.mediaId !== "string" || !UUID.test(value.mediaId) ||
      (value.decision !== "approved" && value.decision !== "rejected") ||
      typeof value.reasonCode !== "string" || !REASONS.has(value.reasonCode) ||
      typeof value.note !== "string" || value.note.trim().length < 10 || value.note.trim().length > 1000) {
    return badRequestResponse("The moderation decision fields are invalid.", { requestId:context.requestId });
  }

  const authorization = await getUserAuthorization(user.id,service,{scopeType:"global",scopeId:"*"});
  const roleSnapshot = authorization.isSuperAdmin ? "super_admin" : authorization.roles.map((role)=>role.roleKey).sort().join(",") || "delegated_portrait_reviewer";
  const result = await service.rpc("decide_recipient_portrait_moderation",{
    p_media_id:value.mediaId,
    p_actor_user_id:user.id,
    p_actor_role_snapshot:roleSnapshot,
    p_decision:value.decision,
    p_reason_code:value.reasonCode,
    p_reviewer_note:value.note.trim(),
    p_request_id:context.requestId,
  });
  if (result.error) {
    if (result.error.code === "42501") return forbiddenResponse("This portrait is not eligible for review by this staff member. The uploader cannot approve their own photo.",{requestId:context.requestId});
    if (result.error.code === "22023") return badRequestResponse("The portrait or moderation decision is no longer eligible.",{requestId:context.requestId});
    throw new Error("The moderation decision could not be recorded.");
  }
  return successResponse({
    decision:value.decision, mediaId:value.mediaId,
    reviewerRoleSnapshot:roleSnapshot,
    remainsPrivate:true,
    accessGranted:false,
  }, value.decision === "approved" ? "Portrait approved; it remains private pending a separate access workflow." : "Portrait rejected and detached from its card.", {
    requestId:context.requestId, cacheControl:"no-store",
  });
},{functionName:"admin-recipient-portrait-moderation",allowedMethods:["GET","POST"]});

Deno.serve(handler);
