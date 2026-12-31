/**
 * Read-only administrative Digital Gifts queue.
 * Returns operational metadata only; never returns recipient/sender PII,
 * message content, credential hashes, or payment-provider details.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const LIMIT_POLICY: RateLimitPolicy = {
  name: "admin-digital-gifts-read-only",
  limit: 60,
  windowSeconds: 900,
};
const STATUSES = new Set([
  "draft", "payment_pending", "paid", "activated", "delivered",
  "scheduled", "opened", "partially_redeemed", "redeemed",
  "expired", "refunded", "cancelled",
]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();

  await requirePermission(user.id, "view_admin_dashboard", service, {
    scopeType: "global",
    scopeId: "*",
  });
  await requireRateLimit({
    policy: LIMIT_POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit") ?? "25";
  const rawOffset = url.searchParams.get("offset") ?? "0";
  const limit = Number(rawLimit);
  const offset = Number(rawOffset);
  const status = url.searchParams.get("status") ?? "all";

  if (!/^\d{1,2}$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      !/^\d{1,7}$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset < 0 ||
      (status !== "all" && !STATUSES.has(status))) {
    return badRequestResponse("The requested Digital Gifts filter or page is invalid.", {
      requestId: context.requestId,
    });
  }

  let query = service.from("digital_gifts")
    .select("id,gift_reference,currency_code,currency_exponent,original_value_minor,remaining_value_minor,status,created_at,activated_at,delivered_at,opened_at,fully_redeemed_at,refunded_at,cancelled_at", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (status !== "all") query = query.eq("status", status);

  const result = await query;
  if (result.error) throw new Error("Digital Gifts could not be loaded.");

  const rows = (result.data ?? []).map((gift) => ({
    reference: gift.gift_reference,
    currency_code: gift.currency_code,
    currency_exponent: gift.currency_exponent,
    original_value_minor: gift.original_value_minor,
    remaining_value_minor: gift.remaining_value_minor,
    status: gift.status,
    created_at: gift.created_at,
    activated_at: gift.activated_at,
    delivered_at: gift.delivered_at,
    opened_at: gift.opened_at,
    fully_redeemed_at: gift.fully_redeemed_at,
    refunded_at: gift.refunded_at,
    cancelled_at: gift.cancelled_at,
  }));

  return successResponse({
    items: rows,
    page: {
      limit,
      offset,
      total: result.count ?? 0,
      has_more: offset + rows.length < (result.count ?? 0),
    },
    filters: { status },
  }, "Digital Gifts operations queue loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-digital-gifts", allowedMethods: ["GET"] });

Deno.serve(handler);
