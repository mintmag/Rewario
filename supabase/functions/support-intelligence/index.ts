/**
 * Staff-only Rewario Support Intelligence.
 * Reads a case only after verifying staff permissions and active assignment.
 * Produces a summary, routing recommendation and editable reply draft.
 * It never changes the case or sends a customer message.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, forbiddenResponse, notFoundResponse, successResponse } from "../_shared/response.ts";
import { authorizeIntelligenceTask, IntelligencePolicyError } from "../_shared/intelligence-core.ts";
import { buildSupportIntelligence } from "../_shared/support-intelligence.ts";

const POLICY: RateLimitPolicy = { name: "support-intelligence", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
const forbidden = (requestId: string) => forbiddenResponse(
  "You are not authorised to use assistance for this support case.",
  { requestId, cacheControl: "no-store" },
);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const input = await parseJsonRequest(request, 2048);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return badRequestResponse("A valid support case is required.", { requestId: context.requestId });
  }
  const body = input as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== "ticketId") ||
      typeof body.ticketId !== "string" || !UUID.test(body.ticketId)) {
    return badRequestResponse("Enter a valid support case reference.", { requestId: context.requestId });
  }

  const [rolesResult, directResult] = await Promise.all([
    service.from("user_roles").select("role_key,scope_type,scope_id").eq("user_id", user.id),
    service.from("user_permissions").select("permission_key,expires_at,scope_type,scope_id")
      .eq("user_id", user.id).in("permission_key", ["view_support_tickets", "manage_support_tickets"]),
  ]);
  if (rolesResult.error || directResult.error) throw new Error("Support permissions could not be verified.");
  const roles = rolesResult.data ?? [];
  const roleKeys = [...new Set(roles.map((role: { role_key: string }) => role.role_key))];
  const rolePermissions = roleKeys.length
    ? await service.from("role_permissions").select("permission_key").in("role_key", roleKeys)
    : { data: [], error: null };
  if (rolePermissions.error) throw new Error("Support permissions could not be verified.");
  const now = Date.now();
  const permissions = new Set([
    ...(rolePermissions.data ?? []).map((item: { permission_key: string }) => item.permission_key),
    ...(directResult.data ?? []).filter((item: { expires_at: string | null }) =>
      !item.expires_at || Date.parse(item.expires_at) > now
    ).map((item: { permission_key: string }) => item.permission_key),
  ]);
  const hasGlobalRole = roles.some((role: { role_key: string; scope_type: string; scope_id: string }) =>
    role.role_key === "super_admin" && role.scope_type === "global" && role.scope_id === "*"
  );
  if (!hasGlobalRole && !permissions.has("view_support_tickets") && !permissions.has("manage_support_tickets")) {
    return forbidden(context.requestId);
  }

  const ticketResult = await service.from("support_tickets")
    .select("id,ticket_reference,user_id,ticket_category,subject,priority,ticket_status")
    .eq("id", body.ticketId).maybeSingle();
  if (ticketResult.error) throw new Error("The support case could not be verified.");
  if (!ticketResult.data) return notFoundResponse("Support case not found.", { requestId: context.requestId });

  // A non-global staff member must have an active personal or team assignment.
  if (!hasGlobalRole) {
    const membershipResult = await service.from("regional_support_team_members")
      .select("team_id").eq("user_id", user.id).eq("member_status", "active");
    if (membershipResult.error) throw new Error("Support team membership could not be verified.");
    const teamIds = [...new Set((membershipResult.data ?? [])
      .map((item: { team_id: string }) => item.team_id)
      .filter((id: string) => UUID.test(id)))];
    let assignmentQuery = service.from("support_ticket_assignments")
      .select("ticket_id")
      .eq("ticket_id", body.ticketId)
      .eq("assignment_status", "active")
      .or("assigned_user_id.eq." + user.id + (teamIds.length ? ",assigned_team_id.in.(" + teamIds.join(",") + ")" : ""));
    const assignment = await assignmentQuery.limit(1);
    if (assignment.error) throw new Error("Support case assignment could not be verified.");
    if (!(assignment.data ?? []).length) return forbidden(context.requestId);
  }

  const tasks = ["support_case_summary", "support_reply_draft", "support_routing_recommendation"] as const;
  try {
    for (const taskKey of tasks) {
      authorizeIntelligenceTask({
        taskKey,
        actorType: "support_staff",
        authorizationVerified: true,
        // The ticket's assignment/global scope has been checked above.
        scopeVerified: true,
      });
    }
  } catch (error) {
    if (error instanceof IntelligencePolicyError) return forbidden(context.requestId);
    throw error;
  }

  const messagesResult = await service.from("support_ticket_messages")
    .select("sender_type,message_type,message_body,is_internal_note,created_at")
    .eq("ticket_id", body.ticketId)
    .eq("is_internal_note", false)
    .order("created_at", { ascending: true })
    .limit(100);
  if (messagesResult.error) throw new Error("The support conversation could not be loaded.");
  const assistance = buildSupportIntelligence(ticketResult.data, messagesResult.data ?? []);
  return successResponse({
    ticketReference: ticketResult.data.ticket_reference,
    ...assistance,
  }, "Support assistance prepared for staff review.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "support-intelligence", allowedMethods: ["POST"] });

Deno.serve(handler);
