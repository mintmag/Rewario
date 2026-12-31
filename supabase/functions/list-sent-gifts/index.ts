/**
 * Authenticated sender endpoint for a minimal, private gift-history view.
 * The sender identity always comes from verified Supabase Auth, never query input.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseSentGiftPageParameters } from "../_shared/sent-gifts.ts";
import { successResponse } from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "list-sent-gifts", limit: 60, windowSeconds: 900 };
const SELECT_FIELDS = "id,gift_reference,status,original_value_minor,remaining_value_minor,currency_code,currency_exponent,recipient_name,created_at,activated_at,scheduled_delivery_at,delivered_at,opened_at,fully_redeemed_at,refunded_at,cancelled_at";

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const page = parseSentGiftPageParameters(new URL(request.url).searchParams);

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  let query = service.from("digital_gifts")
    .select(SELECT_FIELDS)
    .eq("sender_user_id", user.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(page.offset, page.offset + page.limit);
  if (page.status) query = query.eq("status", page.status);

  const result = await query;
  if (result.error) throw new Error("Your sent gifts could not be loaded.");
  const rows = Array.isArray(result.data) ? result.data : [];
  const hasMore = rows.length > page.limit;

  return successResponse({
    gifts: rows.slice(0, page.limit),
    pagination: {
      limit: page.limit,
      offset: page.offset,
      has_more: hasMore,
      next_offset: hasMore ? page.offset + page.limit : null,
    },
  }, "Your sent gifts were loaded.", { requestId: context.requestId });
}, { functionName: "list-sent-gifts", allowedMethods: ["GET"] });

Deno.serve(handler);
