/**
 * Staff-only, read-only support queue.
 * Access is derived from server-side Rewario roles/permissions and active team membership.
 * Customers never receive this endpoint's internal notes or staff-only fields.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-support-queue", limit: 60, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const forbidden = (requestId: string) => new Response(JSON.stringify({
  success: false, message: "Your account is not authorised to view the support workspace.",
  request_id: requestId,
}), { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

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
    .select("role_key,scope_type,scope_id")
    .eq("user_id", user.id);
  if (roleResult.error) throw new Error("Support permissions could not be verified.");
  const roles = roleResult.data ?? [];
  const roleKeys = [...new Set(roles.map((r: { role_key: string }) => r.role_key))];
  const permissionResult = roleKeys.length
    ? await service.from("role_permissions").select("permission_key").in("role_key", roleKeys)
    : { data: [], error: null };
  if (permissionResult.error) throw new Error("Support permissions could not be verified.");
  const directResult = await service.from("user_permissions")
    .select("permission_key,expires_at,scope_type,scope_id")
    .eq("user_id", user.id)
    .in("permission_key", ["view_support_tickets", "manage_support_tickets"]);
  if (directResult.error) throw new Error("Support permissions could not be verified.");
  const permissions = new Set([
    ...(permissionResult.data ?? []).map((p: { permission_key: string }) => p.permission_key),
    ...(directResult.data ?? []).filter((p: { expires_at: string | null }) =>
      !p.expires_at || Date.parse(p.expires_at) > Date.now()
    ).map((p: { permission_key: string }) => p.permission_key),
  ]);
  const hasGlobalRole = roles.some((r: { role_key: string; scope_type: string; scope_id: string }) =>
    r.role_key === "super_admin" && r.scope_type === "global" && r.scope_id === "*"
  );
  if (!hasGlobalRole && !permissions.has("view_support_tickets") && !permissions.has("manage_support_tickets")) {
    return forbidden(context.requestId);
  }

  const url = new URL(request.url);
  const limit = Number(url.searchParams.get("limit") ?? "50");
  const status = url.searchParams.get("status") ?? "all";
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !["all","open","assigned","in_progress","waiting_for_customer","waiting_for_internal_team","escalated","resolved","closed","reopened","cancelled"].includes(status)) {
    return badRequestResponse("Invalid support queue filter.", { requestId: context.requestId });
  }

  // Only the single Super Admin receives platform-wide case visibility.
  // Even a globally assigned support_agent remains limited to explicit assignments.
  const isGlobal = hasGlobalRole;
  let ticketIds: string[] | null = null;
  if (!isGlobal) {
    const memberships = await service.from("regional_support_team_members")
      .select("team_id").eq("user_id", user.id).eq("member_status", "active");
    if (memberships.error) throw new Error("Support team membership could not be verified.");
    const teamIds = [...new Set((memberships.data ?? []).map((m: { team_id: string }) => m.team_id).filter((id: string) => UUID.test(id)))];
    const assignmentQuery = service.from("support_ticket_assignments")
      .select("ticket_id")
      .eq("assignment_status", "active")
      .or("assigned_user_id.eq." + user.id + (teamIds.length ? ",assigned_team_id.in.(" + teamIds.join(",") + ")" : ""))
      .limit(500);
    const assigned = await assignmentQuery;
    if (assigned.error) throw new Error("Your assigned support cases could not be loaded.");
    ticketIds = [...new Set((assigned.data ?? []).map((a: { ticket_id: string }) => a.ticket_id))];
    if (!ticketIds.length) {
      return successResponse({ tickets: [], permissions: {
        can_manage: permissions.has("manage_support_tickets"),
      }, pagination: { limit, returned: 0 } }, "No support cases are assigned to your team.", {
        requestId: context.requestId, cacheControl: "no-store",
      });
    }
  }

  let ticketQuery = service.from("support_tickets")
    .select("id,ticket_reference,user_id,customer_name,ticket_category,subject,priority,ticket_status,assigned_team_id,first_response_at,last_customer_response_at,last_agent_response_at,resolved_at,created_at,updated_at")
    .order("created_at", { ascending: false }).limit(limit);
  if (ticketIds) ticketQuery = ticketQuery.in("id", ticketIds);
  if (status !== "all") ticketQuery = ticketQuery.eq("ticket_status", status);
  const ticketsResult = await ticketQuery;
  if (ticketsResult.error) throw new Error("Support queue could not be loaded.");
  const tickets = ticketsResult.data ?? [];
  const ids = tickets.map((t: { id: string }) => t.id);
  let messages: Record<string, unknown>[] = [];
  if (ids.length) {
    const messageResult = await service.from("support_ticket_messages")
      .select("id,ticket_id,sender_type,message_type,message_body,is_internal_note,created_at")
      .in("ticket_id", ids).order("created_at", { ascending: true });
    if (messageResult.error) throw new Error("Support conversation details could not be loaded.");
    messages = messageResult.data ?? [];
  }
  const byTicket = new Map<string, Record<string, unknown>[]>();
  for (const message of messages) {
    const id = String(message.ticket_id);
    const list = byTicket.get(id) ?? [];
    list.push(message);
    byTicket.set(id, list);
  }
  let slaByTicket = new Map<string, Record<string, unknown>>();
  let pausesByTicket = new Map<string, Record<string, unknown>[]>();
  if (ids.length) {
    const [slaResult, pauseResult] = await Promise.all([
      service.from("support_ticket_sla")
        .select("ticket_id,sla_clock_mode,first_response_due_at,resolution_due_at,first_response_met_at,resolution_met_at,first_response_breached_at,resolution_breached_at")
        .in("ticket_id", ids),
      service.from("support_ticket_sla_pauses")
        .select("id,ticket_id,pause_reason,clock_mode,started_at,resumed_at,paused_seconds,paused_business_seconds")
        .in("ticket_id", ids).order("started_at", { ascending: false }).limit(500),
    ]);
    if (slaResult.error || pauseResult.error) throw new Error("Support SLA details could not be loaded.");
    slaByTicket = new Map<string, Record<string, unknown>>(
      (slaResult.data ?? []).map((item: Record<string, unknown>) => [String(item.ticket_id), item] as [string, Record<string, unknown>])
    );
    for (const pause of pauseResult.data ?? []) {
      const id = String(pause.ticket_id);
      const list = pausesByTicket.get(id) ?? [];
      list.push(pause);
      pausesByTicket.set(id, list);
    }
  }
  let assignableTeams: { id: string; team_name: string; team_type: string }[] = [];
  if (hasGlobalRole) {
    const teams = await service.from("regional_support_teams")
      .select("id,team_name,team_type").eq("team_status","active")
      .order("team_name").limit(100);
    if (teams.error) throw new Error("Support teams could not be loaded.");
    assignableTeams = teams.data ?? [];
  } else {
    const leadMemberships = await service.from("regional_support_team_members")
      .select("team_id").eq("user_id",user.id).eq("member_status","active").eq("member_role","team_lead");
    if (leadMemberships.error) throw new Error("Your support team permissions could not be verified.");
    const leadTeamIds = [...new Set((leadMemberships.data ?? []).map((m: {team_id:string})=>m.team_id))];
    if (leadTeamIds.length) {
      const teams = await service.from("regional_support_teams")
        .select("id,team_name,team_type").in("id",leadTeamIds).eq("team_status","active")
        .order("team_name").limit(100);
      if (teams.error) throw new Error("Support teams could not be loaded.");
      assignableTeams = teams.data ?? [];
    }
  }
  return successResponse({
    tickets: tickets.map((ticket: { id: string }) => ({
      ...ticket,
      messages: byTicket.get(ticket.id) ?? [],
      sla: slaByTicket.get(ticket.id) ?? null,
      slaPauses: pausesByTicket.get(ticket.id) ?? [],
    })),
    permissions: { can_manage: permissions.has("manage_support_tickets") || hasGlobalRole || assignableTeams.length > 0 },
    assignableTeams,
    pagination: { limit, returned: tickets.length },
  }, "Authorised support queue loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-support-queue", allowedMethods: ["GET"] });

Deno.serve(handler);
