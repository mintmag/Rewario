import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { jsonResponse } from "../_shared/response.ts";

const POLICY = { name: "admin-staff-directory", limit: 20, windowSeconds: 900 };
const forbidden = (requestId: string) => new Response(JSON.stringify({
  success: false,
  message: "Only the global Super Admin can view staff role assignments.",
  request_id: requestId,
}), { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });
  const { data: ownRole, error: ownRoleError } = await service.from("user_roles")
    .select("role_key")
    .eq("user_id", user.id)
    .eq("role_key", "super_admin")
    .eq("scope_type", "global")
    .eq("scope_id", "*")
    .maybeSingle();
  if (ownRoleError) throw new Error("Staff directory permissions could not be verified.");
  if (!ownRole) return forbidden(context.requestId);

  const [rolesResult, permissionsResult, mappingsResult, assignmentsResult] = await Promise.all([
    service.from("app_roles").select("role_key,role_name,description,is_system_role").order("role_name"),
    service.from("permissions").select("permission_key,description").order("permission_key"),
    service.from("role_permissions").select("role_key,permission_key"),
    service.from("user_roles").select("role_key,scope_type,scope_id,created_at").neq("role_key", "customer").order("created_at", { ascending: false }).limit(5000),
  ]);
  if (rolesResult.error || permissionsResult.error || mappingsResult.error || assignmentsResult.error) {
    throw Object.assign(new Error("Staff role information could not be loaded."), { status: 503, code: "ADMIN_STAFF_DIRECTORY_UNAVAILABLE" });
  }

  const permissionsByRole: Record<string, string[]> = {};
  for (const mapping of mappingsResult.data ?? []) {
    permissionsByRole[mapping.role_key] ??= [];
    permissionsByRole[mapping.role_key].push(mapping.permission_key);
  }
  const grouped = new Map<string, { role_key: string; scope_type: string; scope_id: string; assignment_count: number; latest_assignment_at: string }>();
  for (const assignment of assignmentsResult.data ?? []) {
    const key = [assignment.role_key, assignment.scope_type, assignment.scope_id].join("|");
    const existing = grouped.get(key);
    if (existing) existing.assignment_count += 1;
    else grouped.set(key, {
      role_key: assignment.role_key,
      scope_type: assignment.scope_type,
      scope_id: assignment.scope_id,
      assignment_count: 1,
      latest_assignment_at: assignment.created_at,
    });
  }
  const assignments = [...grouped.values()];
  const superAdminCount = assignments
    .filter(item => item.role_key === "super_admin" && item.scope_type === "global" && item.scope_id === "*")
    .reduce((sum, item) => sum + item.assignment_count, 0);

  return jsonResponse({
    success: true,
    message: "Staff role directory loaded.",
    data: {
      roles: (rolesResult.data ?? []).filter(role => role.role_key !== "customer").map(role => ({
        ...role,
        permissions: permissionsByRole[role.role_key] ?? [],
        permission_count: (permissionsByRole[role.role_key] ?? []).length,
      })),
      permissions: permissionsResult.data ?? [],
      assignments,
      summary: {
        assigned_role_count: (assignmentsResult.data ?? []).length,
        distinct_role_count: new Set((assignmentsResult.data ?? []).map(item => item.role_key)).size,
        global_super_admin_count: superAdminCount,
        regional_assignment_count: assignments.filter(item => item.scope_type !== "global").reduce((sum, item) => sum + item.assignment_count, 0),
      },
    },
    requestId: context.requestId,
  }, { status: 200, requestId: context.requestId });
}, { functionName: "admin-staff-directory", allowedMethods: ["POST"] });

Deno.serve(handler);
