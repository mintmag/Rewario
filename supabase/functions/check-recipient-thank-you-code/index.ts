import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { resolveRecipientThankYouContext } from "../_shared/recipient-thank-you.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { jsonResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const IP_POLICY: RateLimitPolicy = { name: "check-recipient-thank-you-ip", limit: 20, windowSeconds: 900 };
const CODE_POLICY: RateLimitPolicy = { name: "check-recipient-thank-you-code", limit: 8, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 4096);
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  const ip = getRequestIpIdentifier(request);
  const giftCode = typeof body.gift_code === "string" ? body.gift_code.trim().toUpperCase() : "";
  await requireRateLimit({ policy: IP_POLICY, identifier: ip, store: limiter });
  await requireRateLimit({ policy: CODE_POLICY, identifier: ip + ":code:" + giftCode, store: limiter });

  const recipientContext = await resolveRecipientThankYouContext(service, giftCode);
  if (!recipientContext) return notFoundResponse();
  if (!recipientContext.isEligible) {
    return jsonResponse({ success: false, message: "This gift has not yet been revealed or delivered." }, { status: 409, requestId: context.requestId });
  }
  if (!recipientContext.isWithinWindow) {
    return jsonResponse({ success: false, message: "The private thank-you response window has closed." }, { status: 410, requestId: context.requestId });
  }

  let existingQuery = service.from("recipient_thank_you_responses").select("id").limit(1);
  existingQuery = recipientContext.contextType === "digital_gift"
    ? existingQuery.eq("gift_id", recipientContext.contextId)
    : existingQuery.eq("surprise_order_id", recipientContext.contextId);
  const existing = await existingQuery.maybeSingle();
  if (existing.error) throw new Error("The thank-you response status could not be checked.");
  if (existing.data) {
    return jsonResponse({ success: false, already_submitted: true, message: "A private thank-you response has already been sent for this gift." }, { status: 409, requestId: context.requestId });
  }

  return successResponse({
    valid: true,
    recipient_display_name: recipientContext.recipientDisplayName,
    response_window_ends_at: recipientContext.responseWindowEndsAt,
    allow_text: recipientContext.policy.allowText,
    allow_voice: recipientContext.policy.allowVoice,
    allow_video: recipientContext.policy.allowVideo,
    max_text_chars: recipientContext.policy.maxTextChars,
  });
}, {
  functionName: "check-recipient-thank-you-code",
  allowedMethods: ["POST"],
});

Deno.serve(handler);
