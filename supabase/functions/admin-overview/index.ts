/**
 * Rewario read-only administrative operations overview.
 * Returns aggregate counts only; no customer, gift, payment or recipient records.
 * Requires the server-verified view_admin_dashboard permission at global scope.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { successResponse } from "../_shared/response.ts";

const ADMIN_OVERVIEW_LIMIT: RateLimitPolicy = {
  name: "admin-read-only-overview",
  limit: 60,
  windowSeconds: 900,
};

const count = async (
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  table: "digital_gifts" | "surprise_orders" | "payment_transactions" | "gift_redemption_orders",
  column?: "status" | "payment_status",
  values?: string[],
): Promise<number> => {
  let query = service.from(table).select("id", { count: "exact", head: true });
  if (column && values?.length) query = query.in(column, values);
  const result = await query;
  if (result.error) throw new Error("The operations summary could not be loaded.");
  return result.count ?? 0;
};

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();

  await requirePermission(user.id, "view_admin_dashboard", service, {
    scopeType: "global",
    scopeId: "*",
  });

  await requireRateLimit({
    policy: ADMIN_OVERVIEW_LIMIT,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const [
    digitalGifts,
    surpriseOrders,
    paymentsAwaiting,
    failedPayments,
    redemptionsAwaiting,
  ] = await Promise.all([
    count(service, "digital_gifts"),
    count(service, "surprise_orders"),
    count(service, "payment_transactions", "status", ["created", "pending", "processing"]),
    count(service, "payment_transactions", "status", ["failed"]),
    count(service, "gift_redemption_orders", "status", ["pending", "processing"]),
  ]);

  return successResponse({
    generated_at: new Date().toISOString(),
    scope: { type: "global", id: "*" },
    metrics: {
      digital_gifts_total: digitalGifts,
      surprise_orders_total: surpriseOrders,
      payments_awaiting_resolution: paymentsAwaiting,
      failed_payments: failedPayments,
      redemptions_awaiting_fulfilment: redemptionsAwaiting,
    },
  }, "Administrative operations summary loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-overview", allowedMethods: ["GET"] });

Deno.serve(handler);
