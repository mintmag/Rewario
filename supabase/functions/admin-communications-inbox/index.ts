/** Staff-only communications inbox read API.
 * Global Super Admin can review all conversations. Other authorised support staff
 * can review only conversations linked to cases actively assigned to them/their team.
 * Unlinked conversations remain Super Admin-only until explicitly assigned.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-communications-inbox", limit: 60, windowSeconds: 900 };
const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });

  const [rolesResult, directResult] = await Promise.all([
    service.from("user_roles").select("role_key,scope_type,scope_id").eq("user_id", user.id),
    service.from("user_permissions").select("permission_key,expires_at").eq("user_id", user.id)
      .in("permission_key", ["view_support_tickets", "manage_support_tickets"]),
  ]);
  if (rolesResult.error || directResult.error) throw new Error("Communications permissions could not be verified.");
  const roles = rolesResult.data ?? [];
  const globalAdmin = roles.some((r: {role_key:string;scope_type:string;scope_id:string}) =>
    r.role_key === "super_admin" && r.scope_type === "global" && r.scope_id === "*");
  const roleKeys = [...new Set(roles.map((r: {role_key:string}) => r.role_key))];
  const rolePermissions = roleKeys.length
    ? await service.from("role_permissions").select("permission_key").in("role_key", roleKeys)
    : {data:[],error:null};
  if (rolePermissions.error) throw new Error("Communications permissions could not be verified.");
  const now = Date.now();
  const keys = new Set([
    ...(rolePermissions.data ?? []).map((p: {permission_key:string}) => p.permission_key),
    ...(directResult.data ?? []).filter((p: {expires_at:string|null}) => !p.expires_at || Date.parse(p.expires_at) > now)
      .map((p: {permission_key:string}) => p.permission_key),
  ]);
  if (!globalAdmin && !keys.has("view_support_tickets") && !keys.has("manage_support_tickets")) {
    return new Response(JSON.stringify({success:false,message:"You are not authorised to view communications."}),{
      status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
    });
  }

  const url = new URL(request.url);
  const channel = url.searchParams.get("channel") ?? "all";
  const limit = Number(url.searchParams.get("limit") ?? "50");
  if (!["all","email","whatsapp"].includes(channel) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return new Response(JSON.stringify({success:false,message:"Invalid inbox filter."}),{
      status:400,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
    });
  }

  let ticketIds: string[] | null = null;
  if (!globalAdmin) {
    const memberships = await service.from("regional_support_team_members").select("team_id")
      .eq("user_id", user.id).eq("member_status", "active");
    if (memberships.error) throw new Error("Your support team scope could not be verified.");
    const teamIds = [...new Set((memberships.data ?? []).map((m: {team_id:string}) => m.team_id))];
    let assignments = service.from("support_ticket_assignments").select("ticket_id")
      .eq("assignment_status", "active")
      .or("assigned_user_id.eq." + user.id + (teamIds.length ? ",assigned_team_id.in.(" + teamIds.join(",") + ")" : ""));
    const assigned = await assignments.limit(500);
    if (assigned.error) throw new Error("Your assigned conversations could not be loaded.");
    ticketIds = [...new Set((assigned.data ?? []).map((a: {ticket_id:string}) => a.ticket_id))];
    if (!ticketIds.length) return successResponse({conversations:[],permissions:{global:false}}, "No assigned communications are available.", {
      requestId:context.requestId,cacheControl:"no-store",
    });
  }

  let query = service.from("communication_conversations")
    .select("id,channel,provider_code,contact_display_name,contact_email,contact_phone,support_ticket_id,conversation_status,last_message_at,created_at")
    .order("last_message_at",{ascending:false}).limit(limit);
  if (channel !== "all") query = query.eq("channel",channel);
  if (ticketIds) query = query.in("support_ticket_id",ticketIds);
  const result = await query;
  if (result.error) throw new Error("Communications inbox could not be loaded.");
  const conversations = result.data ?? [];
  const ids = conversations.map((c: {id:string}) => c.id);
  let messages: Record<string,unknown>[] = [];
  if (ids.length) {
    const messageResult = await service.from("communication_messages")
      .select("id,conversation_id,channel,direction,message_type,subject,message_text,media_metadata,provider_timestamp")
      .in("conversation_id",ids).order("provider_timestamp",{ascending:true}).limit(1000);
    if (messageResult.error) throw new Error("Communication history could not be loaded.");
    messages = messageResult.data ?? [];
  }
  const byConversation = new Map<string,Record<string,unknown>[]>();
  for (const message of messages) {
    const id=String(message.conversation_id),list=byConversation.get(id)??[];
    list.push(message);byConversation.set(id,list);
  }
  return successResponse({
    conversations:conversations.map((conversation: {id:string})=>({...conversation,messages:byConversation.get(conversation.id)??[]})),
    permissions:{global:globalAdmin,read_only:true},
  },"Authorised communications loaded.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-communications-inbox",allowedMethods:["GET"]});
Deno.serve(handler);
