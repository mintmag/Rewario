import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { jsonResponse } from "../_shared/response.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { assertObject, parseJsonRequest, ValidationError } from "../_shared/validation.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "vtu-history", limit: 30, windowSeconds: 300 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 2 * 1024);
  assertObject(body);
  if (Object.keys(body).some((key) => key !== "page")) {
    throw new ValidationError("The purchase history request is invalid.");
  }
  const page = body.page === undefined ? 1 : Number(body.page);
  if (!Number.isInteger(page) || page < 1 || page > 50) {
    throw new ValidationError("Choose a valid purchase history page.");
  }

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const pageSize = 20;
  const start = (page - 1) * pageSize;
  const { data, error, count } = await service.from("vtu_transactions")
    .select("id,service_type,network_code,recipient_phone,amount_minor,currency_code,status,created_at,completed_at", { count: "exact" })
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(start, start + pageSize - 1);

  if (error) throw new Error("Purchase history is temporarily unavailable.");

  const purchases = (data ?? []).map((item) => ({
    id: item.id,
    service: item.service_type,
    network: item.network_code,
    recipient: typeof item.recipient_phone === "string"
      ? item.recipient_phone.replace(/^(?:\+234|234)?(\d{3})\d{4}(\d{4})$/, "$1••••$2")
      : "",
    amount_minor: String(item.amount_minor),
    currency: item.currency_code,
    status: item.status,
    created_at: item.created_at,
    completed_at: item.completed_at,
  }));

  return jsonResponse({
    success: true,
    message: "Your purchase history is ready.",
    data: { purchases, page, page_size: pageSize, total: count ?? 0, has_more: start + purchases.length < (count ?? 0) },
    requestId: context.requestId,
  }, { status: 200, requestId: context.requestId });
}, { functionName: "vtu-history", allowedMethods: ["POST"] });

Deno.serve(handler);
