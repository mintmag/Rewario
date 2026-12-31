/** Super-admin-only, read-only queue for VTU transactions awaiting reconciliation. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-vtu-reconciliation", limit: 60, windowSeconds: 900 };
const ACTIVE = ["reserved", "processing", "unknown"] as const;

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const roleResult = await service.from("user_roles")
    .select("role_key,scope_type,scope_id").eq("user_id", user.id);
  if (roleResult.error) throw new Error("Administrator permissions could not be verified.");
  const isSuperAdmin = (roleResult.data ?? []).some((role: {
    role_key: string; scope_type: string; scope_id: string;
  }) => role.role_key === "super_admin" && role.scope_type === "global" && role.scope_id === "*");
  if (!isSuperAdmin) {
    return new Response(JSON.stringify({
      success: false,
      message: "This workspace is available to the platform administrator only.",
      request_id: context.requestId,
    }), {
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit") ?? "25";
  const rawOffset = url.searchParams.get("offset") ?? "0";
  const status = url.searchParams.get("status") ?? "active";
  const limit = Number(rawLimit);
  const offset = Number(rawOffset);
  const allowedStatuses = new Set(["active", "reserved", "processing", "unknown", "succeeded", "refunded"]);
  if (!/^[0-9]{1,2}$/.test(rawLimit) || !Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !/^[0-9]{1,7}$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset < 0 ||
      !allowedStatuses.has(status)) {
    return badRequestResponse("Choose a valid transaction filter and page.", { requestId: context.requestId });
  }

  let query = service.from("vtu_transactions")
    .select("id,service_type,network_code,amount_minor,currency_code,status,failure_code,created_at,updated_at,completed_at", { count: "exact" })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .range(offset, offset + limit - 1);
  if (status === "active") query = query.in("status", [...ACTIVE]);
  else query = query.eq("status", status);
  const result = await query;
  if (result.error) throw new Error("VTU transaction records could not be loaded.");

  const transactions = (result.data ?? []).map((row) => ({
    reference: row.id,
    service: row.service_type,
    network: row.network_code,
    amount_minor: String(row.amount_minor),
    currency: row.currency_code,
    status: row.status,
    failure_code: row.failure_code,
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at,
  }));
  const total = result.count ?? 0;
  return successResponse({
    transactions,
    page: { limit, offset, total, has_more: offset + transactions.length < total },
    filter: status,
  }, "VTU reconciliation queue loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-vtu-reconciliation", allowedMethods: ["GET"] });

Deno.serve(handler);
