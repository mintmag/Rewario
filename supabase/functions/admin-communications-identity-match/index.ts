/** Staff-approved verified account matching for inbound WhatsApp conversations. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-communications-identity-match", limit: 10, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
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
  const allowed = new Set([
    ...(rolePermissions.data ?? []).map((p: {permission_key:string}) => p.permission_key),
    ...(directResult.data ?? []).filter((p: {expires_at:string|null}) => !p.expires_at || Date.parse(p.expires_at) > Date.now())
      .map((p: {permission_key:string}) => p.permission_key),
  ]);
  if (!globalAdmin && !allowed.has("view_support_tickets") && !allowed.has("manage_support_tickets")) {
    return new Response(JSON.stringify({success:false,message:"You are not authorised to verify communications identity."}), {
      status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
    });
  }

  let body: Record<string,unknown>;
  try {
    const value = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    body = value as Record<string,unknown>;
  } catch {
    return badRequestResponse("Enter valid conversation verification details.", {requestId:context.requestId});
  }
  const conversationId = typeof body.conversationId === "string" ? body.conversationId : "";
  if (!UUID.test(conversationId)) {
    return badRequestResponse("Choose a valid conversation.", {requestId:context.requestId});
  }

  const contact = await service.from("communication_conversations")
    .select("external_contact_id").eq("id",conversationId).maybeSingle();
  if (contact.error) throw new Error("Conversation identity evidence could not be read.");
  if (!contact.data || typeof contact.data.external_contact_id !== "string") {
    return new Response(JSON.stringify({success:false,message:"This conversation is no longer available."}), {
      status:404,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
    });
  }
  const auditKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();
  if (!auditKey) throw new Error("Identity audit configuration is unavailable.");
  const hmacKey = await crypto.subtle.importKey(
    "raw",new TextEncoder().encode(auditKey),{name:"HMAC",hash:"SHA-256"},false,["sign"],
  );
  const fingerprint = new Uint8Array(await crypto.subtle.sign(
    "HMAC",hmacKey,new TextEncoder().encode(contact.data.external_contact_id),
  ));
  const contactHash = [...fingerprint].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  const result = await service.rpc("admin_match_communication_customer_atomic", {
    p_actor_user_id: user.id,
    p_conversation_id: conversationId,
    p_request_id: context.requestId,
    p_verified_contact_hash: contactHash,
  });
  if (result.error) {
    const message = (result.error.message || "").toLowerCase();
    if (message.includes("not assigned") || message.includes("permission")) {
      return new Response(JSON.stringify({success:false,message:"This conversation must be assigned to you or your active support team before identity verification."}), {
        status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
      });
    }
    if (message.includes("conversation not found")) {
      return new Response(JSON.stringify({success:false,message:"This conversation is no longer available."}), {
        status:404,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
      });
    }
    if (message.includes("different customer") || message.includes("manual review")) {
      return new Response(JSON.stringify({success:false,message:"This conversation has conflicting identity evidence and requires a Super Admin review."}), {
        status:409,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
      });
    }
    throw new Error("Verified customer matching could not be completed.");
  }

  const data = result.data as {matched?:boolean;linked_user_id?:string;already_linked?:boolean;reason?:string};
  if (data?.matched !== true) {
    return successResponse({matched:false,reason:data?.reason || "no_confirmed_account_phone_match"},
      "No Rewario account with a confirmed matching phone number was found. No account was linked.", {
        requestId:context.requestId,cacheControl:"no-store",
      });
  }
  return successResponse({matched:true,already_linked:data.already_linked===true},
    data.already_linked ? "This conversation is already linked to the verified Rewario account." : "The WhatsApp sender number matched a confirmed Rewario account phone. The conversation has been linked and audited.",
    {requestId:context.requestId,cacheControl:"no-store"});
}, {functionName:"admin-communications-identity-match",allowedMethods:["POST"]});
Deno.serve(handler);
