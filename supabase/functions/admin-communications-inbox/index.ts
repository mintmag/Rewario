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

  let conversationIds: string[] | null = null;
  let teamIds: string[] = [];
  let assignableTeams: {id:string;team_name:string;team_type:string}[] = [];
  let assignableMembers: {team_id:string;user_id:string;display_name:string;member_role:string}[] = [];
  if (!globalAdmin) {
    const memberships = await service.from("regional_support_team_members").select("team_id,member_role")
      .eq("user_id", user.id).eq("member_status", "active");
    if (memberships.error) throw new Error("Your support team scope could not be verified.");
    teamIds = [...new Set((memberships.data ?? []).map((m: {team_id:string}) => m.team_id))];
    const leadTeamIds = [...new Set((memberships.data ?? [])
      .filter((m: {member_role:string}) => m.member_role === "team_lead")
      .map((m: {team_id:string}) => m.team_id))];
    const scopeFilters = ["assigned_user_id.eq." + user.id];
    if (teamIds.length) scopeFilters.push("and(assigned_user_id.is.null,assigned_team_id.in.(" + teamIds.join(",") + "))");
    if (leadTeamIds.length) scopeFilters.push("assigned_team_id.in.(" + leadTeamIds.join(",") + ")");
    const assigned = await service.from("communication_conversation_assignments")
      .select("conversation_id").eq("assignment_status","active")
      .or(scopeFilters.join(",")).limit(500);
    if (assigned.error) throw new Error("Your assigned conversations could not be loaded.");
    conversationIds = [...new Set((assigned.data ?? []).map((a:{conversation_id:string})=>a.conversation_id))];
    if (!conversationIds.length) return successResponse({conversations:[],permissions:{global:false,read_only:true},assignableTeams:[]}, "No conversations are assigned to you or your team.", {
      requestId:context.requestId,cacheControl:"no-store",
    });
    if(leadTeamIds.length){
      const teams=await service.from("regional_support_teams").select("id,team_name,team_type")
        .in("id",leadTeamIds).eq("team_status","active").order("team_name").limit(100);
      if(teams.error)throw new Error("Your support teams could not be loaded.");
      assignableTeams=teams.data??[];
    }
  } else {
    const teams=await service.from("regional_support_teams").select("id,team_name,team_type")
      .eq("team_status","active").order("team_name").limit(100);
    if(teams.error)throw new Error("Support teams could not be loaded.");
    assignableTeams=teams.data??[];
  }

  const assignableTeamIds=assignableTeams.map(team=>team.id);
  if(assignableTeamIds.length){
    const members=await service.from("regional_support_team_members")
      .select("team_id,user_id,member_role").in("team_id",assignableTeamIds)
      .eq("member_status","active").in("member_role",["team_lead","support_agent","specialist"]).limit(500);
    if(members.error)throw new Error("Assignable support staff could not be loaded.");
    const memberIds=[...new Set((members.data??[]).map((m:{user_id:string})=>m.user_id))];
    const profiles=memberIds.length?await service.from("profiles").select("id,display_name,first_name,last_name").in("id",memberIds):{data:[],error:null};
    if(profiles.error)throw new Error("Support staff names could not be loaded.");
    const profileMap=new Map((profiles.data??[]).map((profile:{id:string;display_name:string|null;first_name:string|null;last_name:string|null})=>[
      profile.id,profile.display_name||[profile.first_name,profile.last_name].filter(Boolean).join(" ")||"Support staff",
    ]));
    assignableMembers=(members.data??[]).map((member:{team_id:string;user_id:string;member_role:string})=>({
      team_id:member.team_id,user_id:member.user_id,member_role:member.member_role,
      display_name:profileMap.get(member.user_id)||"Support staff",
    }));
  }

  let query = service.from("communication_conversations")
    .select("id,channel,provider_code,provider_account_id,external_contact_id,contact_display_name,contact_email,contact_phone,linked_user_id,identity_verified_at,identity_verification_method,support_ticket_id,conversation_status,last_message_at,created_at")
    .order("last_message_at",{ascending:false}).limit(limit);
  if (channel !== "all") query = query.eq("channel",channel);
  if (conversationIds) query = query.in("id",conversationIds);
  const result = await query;
  if (result.error) throw new Error("Communications inbox could not be loaded.");
  const conversations = result.data ?? [];
  const conversationIdsForAssignments=conversations.map((c:{id:string})=>c.id);
  let assignmentsByConversation=new Map<string,Record<string,unknown>>();
  if(conversationIdsForAssignments.length){
    const assignmentResult=await service.from("communication_conversation_assignments")
      .select("conversation_id,assigned_team_id,assigned_user_id,assignment_note,assigned_at")
      .eq("assignment_status","active").in("conversation_id",conversationIdsForAssignments);
    if(assignmentResult.error)throw new Error("Conversation routing details could not be loaded.");
    const teamIdsForAssignments=[...new Set((assignmentResult.data??[]).map((a:{assigned_team_id:string})=>a.assigned_team_id))];
    const teamNames=teamIdsForAssignments.length?await service.from("regional_support_teams").select("id,team_name,team_type").in("id",teamIdsForAssignments):{data:[],error:null};
    if(teamNames.error)throw new Error("Conversation team details could not be loaded.");
    const teamsById=new Map((teamNames.data??[]).map((t:{id:string;team_name:string;team_type:string})=>[t.id,t]));
    assignmentsByConversation=new Map((assignmentResult.data??[]).map((a:Record<string,unknown>)=>[
      String(a.conversation_id),{...a,team:teamsById.get(String(a.assigned_team_id))??null},
    ]));
  }
  const ids = conversations.map((c: {id:string}) => c.id);
  let messages: Record<string,unknown>[] = [];
  if (ids.length) {
    const messageResult = await service.from("communication_messages")
      .select("id,conversation_id,channel,direction,message_type,subject,message_text,media_metadata,provider_timestamp,email_authentication_status,email_message_id,email_references")
      .in("conversation_id",ids).order("provider_timestamp",{ascending:true}).limit(1000);
    if (messageResult.error) throw new Error("Communication history could not be loaded.");
    messages = messageResult.data ?? [];
    const messageIds = messages.map((message) => String(message.id)).filter(Boolean);
    if (messageIds.length) {
      const attachmentResult = await service.from("communication_message_attachments")
        .select("id,message_id,filename,content_type,byte_size,attachment_status,scan_status")
        .in("message_id",messageIds).limit(500);
      if (attachmentResult.error) throw new Error("Email attachment metadata could not be loaded.");
      const attachmentsByMessage = new Map<string,Record<string,unknown>[]>();
      for (const attachment of attachmentResult.data ?? []) {
        const list=attachmentsByMessage.get(attachment.message_id)??[];
        list.push(attachment);attachmentsByMessage.set(attachment.message_id,list);
      }
      messages = messages.map((message:Record<string,unknown>) => ({...message,attachments:attachmentsByMessage.get(String(message.id))??[]}));
    }
  }
  let whatsappReplyStatuses:Record<string,unknown>[]=[];
  let whatsappPreferences:Record<string,unknown>[]=[];
  if(ids.length){
    const whatsappConversations=conversations.filter((item:Record<string,unknown>)=>item.channel==="whatsapp"&&item.provider_code==="meta_whatsapp");
    const contactIds=[...new Set(whatsappConversations.map((item:Record<string,unknown>)=>String(item.external_contact_id)).filter(Boolean))];
    const accountIds=[...new Set(whatsappConversations.map((item:Record<string,unknown>)=>String(item.provider_account_id)).filter(Boolean))];
    if(contactIds.length&&accountIds.length){
      const preferenceResult=await service.from("communication_channel_preferences")
        .select("provider_account_id,external_contact_id,preference_status,effective_at,preference_source")
        .eq("channel","whatsapp").eq("provider_code","meta_whatsapp").eq("purpose","support").in("provider_account_id",accountIds).in("external_contact_id",contactIds);
      if(preferenceResult.error)throw new Error("WhatsApp customer preferences could not be loaded.");
      whatsappPreferences=preferenceResult.data??[];
    }
  }
  const whatsappPreferenceByContact=new Map<string,Record<string,unknown>>();
  for(const preference of whatsappPreferences)whatsappPreferenceByContact.set(String(preference.provider_account_id)+":"+String(preference.external_contact_id),preference);
  if(ids.length){
    const statusResult=await service.from("communication_outbound_whatsapp_replies")
      .select("conversation_id,template_key,reply_status,created_at,last_status_at")
      .in("conversation_id",ids).order("created_at",{ascending:false}).limit(300);
    if(statusResult.error)throw new Error("WhatsApp delivery status could not be loaded.");
    whatsappReplyStatuses=statusResult.data??[];
  }
  const whatsappStatusesByConversation=new Map<string,Record<string,unknown>[]>();
  for(const status of whatsappReplyStatuses){
    const key=String(status.conversation_id),list=whatsappStatusesByConversation.get(key)??[];
    list.push(status);whatsappStatusesByConversation.set(key,list);
  }
  const byConversation = new Map<string,Record<string,unknown>[]>();
  for (const message of messages) {
    const id=String(message.conversation_id),list=byConversation.get(id)??[];
    list.push(message);byConversation.set(id,list);
  }
  return successResponse({
    conversations:conversations.map((conversation: {id:string;channel:string;provider_account_id:string;external_contact_id:string;linked_user_id:string|null;identity_verified_at:string|null;identity_verification_method:string|null})=>{
      const {linked_user_id,provider_account_id,external_contact_id,...safeConversation}=conversation;
      return {...safeConversation,identity_linked:Boolean(linked_user_id),
        assignment:assignmentsByConversation.get(conversation.id)??null,
        messages:byConversation.get(conversation.id)??[],whatsappReplyStatuses:whatsappStatusesByConversation.get(conversation.id)??[],
        whatsappPreference:conversation.channel==="whatsapp"?whatsappPreferenceByContact.get(String(conversation.provider_account_id)+":"+String(conversation.external_contact_id))??null:null};
    }),
    permissions:{global:globalAdmin,read_only:true,can_send_email_reply:globalAdmin||keys.has("manage_support_tickets"),can_send_whatsapp_reply:globalAdmin||keys.has("manage_support_tickets")},
    whatsapp_support_templates:(()=>{try{const raw=Deno.env.get("META_WHATSAPP_SUPPORT_TEMPLATES");if(!raw)return [];const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return [];return Object.entries(parsed).filter(([key,value])=>/^[a-z0-9_]{2,64}$/.test(key)&&value&&typeof value==="object"&&Number.isInteger((value as Record<string,unknown>).parameterCount)).map(([key,value])=>({key,label:key.replace(/_/g," ").replace(/\b\w/g,(m)=>m.toUpperCase()),parameterCount:(value as Record<string,unknown>).parameterCount}));}catch{return [];}})(),
    assignableTeams,
    assignableMembers,
  },"Authorised communications loaded.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-communications-inbox",allowedMethods:["GET"]});
Deno.serve(handler);
