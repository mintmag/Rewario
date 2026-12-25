import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-merchant-memberships", limit: 24, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROLES = new Set(["merchant_owner", "merchant_admin", "catalog_manager", "store_manager", "viewer"]);

async function body(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > 4096) { await reader.cancel(); return null; }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}
async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (item) => item.toString(16).padStart(2, "0")).join("");
}
function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const isRewarioAdmin = authorization.isSuperAdmin || authorization.permissions.includes("manage_marketplace_memberships");

  if (request.method === "GET") {
    const merchantId = new URL(request.url).searchParams.get("merchantId") ?? "";
    if (!UUID.test(merchantId)) return badRequestResponse("A valid merchant ID is required.", { requestId: context.requestId });
    let actorMembership: Record<string, unknown> | null = null;
    if (!isRewarioAdmin) {
      const membershipResult = await service.from("marketplace_merchant_memberships")
        .select("id,merchant_id,member_role,membership_status")
        .eq("merchant_id", merchantId).eq("user_id", user.id).eq("membership_status", "active").maybeSingle();
      if (membershipResult.error) throw new Error("Merchant team access could not be checked.");
      actorMembership = membershipResult.data;
      if (!actorMembership || !["merchant_owner", "merchant_admin"].includes(String(actorMembership.member_role))) {
        return forbiddenResponse("Only a merchant owner or administrator may view team membership.", { requestId: context.requestId });
      }
    }
    const [membersResult, invitationsResult] = await Promise.all([
      service.from("marketplace_merchant_memberships")
        .select("id,user_id,member_email,member_role,membership_status,accepted_at,created_at,updated_at")
        .eq("merchant_id", merchantId).order("created_at", { ascending: true }).limit(200),
      service.from("marketplace_merchant_invitations")
        .select("id,invitation_reference,target_email,member_role,invitation_status,invited_by_user_id,accepted_by_user_id,accepted_at,expires_at,created_at")
        .eq("merchant_id", merchantId).order("created_at", { ascending: false }).limit(200),
    ]);
    if (membersResult.error || invitationsResult.error) throw new Error("Merchant team records could not be loaded.");
    const invitations = (invitationsResult.data ?? []).map((item) => ({
      ...item,
      invitation_status: item.invitation_status === "pending" && Date.parse(item.expires_at) <= Date.now() ? "expired" : item.invitation_status,
    }));
    return successResponse({
      merchantId, memberships: membersResult.data ?? [], invitations,
      capabilities: {
        invite: isRewarioAdmin || actorMembership?.member_role === "merchant_owner" || actorMembership?.member_role === "merchant_admin",
        revoke: isRewarioAdmin || actorMembership?.member_role === "merchant_owner" || actorMembership?.member_role === "merchant_admin",
        canInviteOwner: isRewarioAdmin,
      },
    }, "Merchant team register loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const value = await body(request);
  if (!value || typeof value.action !== "string") return badRequestResponse("A valid merchant team action is required.", { requestId: context.requestId });

  if (value.action === "create_invitation") {
    const merchantId = typeof value.merchantId === "string" ? value.merchantId : "";
    const email = typeof value.email === "string" ? value.email.trim().toLowerCase() : "";
    const role = typeof value.role === "string" ? value.role : "";
    if (!UUID.test(merchantId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !ROLES.has(role)) {
      return badRequestResponse("Enter a valid email, merchant and team role.", { requestId: context.requestId });
    }
    if (isRewarioAdmin && role !== "merchant_owner") {
      return badRequestResponse("Rewario staff may issue only the initial merchant owner invitation.", { requestId: context.requestId });
    }
    if (!isRewarioAdmin) {
      const membershipResult = await service.from("marketplace_merchant_memberships")
        .select("member_role").eq("merchant_id", merchantId).eq("user_id", user.id).eq("membership_status", "active").maybeSingle();
      if (membershipResult.error) throw new Error("Merchant team permission could not be checked.");
      const actorRole = membershipResult.data?.member_role;
      if (!actorRole || !["merchant_owner", "merchant_admin"].includes(actorRole)) {
        return forbiddenResponse("Only an active merchant owner or administrator may invite team members.", { requestId: context.requestId });
      }
      if (actorRole === "merchant_admin" && !["catalog_manager", "store_manager", "viewer"].includes(role)) {
        return forbiddenResponse("Merchant administrators may invite catalog, store or viewer roles only.", { requestId: context.requestId });
      }
      if (actorRole === "merchant_owner" && role === "merchant_owner") {
        return forbiddenResponse("A merchant cannot invite another owner through the team invitation flow.", { requestId: context.requestId });
      }
    }
    const token = randomToken();
    const result = await service.rpc("create_marketplace_merchant_invitation_atomic", {
      p_actor_user_id: user.id, p_merchant_id: merchantId, p_target_email: email,
      p_target_role: role, p_token_hash: await sha256(token),
      p_expires_at: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
      p_is_rewario_admin: isRewarioAdmin, p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "22023") return badRequestResponse("The merchant is not eligible or the invitation details are invalid.", { requestId: context.requestId });
      if (result.error.code === "23505") return conflictResponse("A pending invitation already exists for this email, or the invitation conflicts with an existing owner. Refresh the team register.", { requestId: context.requestId });
      if (result.error.code === "42501") return forbiddenResponse("You do not have permission to invite this role.", { requestId: context.requestId });
      throw new Error("The merchant invitation could not be created.");
    }
    const record = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!record?.invitation_id) throw new Error("The invitation service returned an invalid result.");
    return successResponse({
      invitation: { id: record.invitation_id, reference: record.invitation_reference, email: record.target_email, role: record.member_role, expiresAt: record.expires_at },
      invitationToken: token,
      delivery: "Copy this token and send it to the invited email address through a verified private channel. The recipient must sign in, visit /merchant-portal/accept.html and enter the token. It is shown only once; Rewario has not sent an email.",
    }, "Merchant invitation created. Copy the token now; it will not be shown again.", { requestId: context.requestId, cacheControl: "no-store", status: 201 });
  }

  if (value.action === "revoke_invitation") {
    const invitationId = typeof value.invitationId === "string" ? value.invitationId : "";
    if (!UUID.test(invitationId)) return badRequestResponse("A valid invitation ID is required.", { requestId: context.requestId });
    const invitation = await service.from("marketplace_merchant_invitations")
      .select("id,merchant_id").eq("id", invitationId).maybeSingle();
    if (invitation.error) throw new Error("The invitation could not be located.");
    if (!invitation.data) return badRequestResponse("The invitation was not found.", { requestId: context.requestId });
    if (!isRewarioAdmin) {
      const membership = await service.from("marketplace_merchant_memberships")
        .select("member_role").eq("merchant_id", invitation.data.merchant_id)
        .eq("user_id", user.id).eq("membership_status", "active").maybeSingle();
      if (membership.error) throw new Error("Merchant team permission could not be checked.");
      if (!membership.data || !["merchant_owner", "merchant_admin"].includes(membership.data.member_role)) {
        return forbiddenResponse("Only a merchant owner or administrator may revoke invitations.", { requestId: context.requestId });
      }
    }
    const result = await service.rpc("revoke_marketplace_merchant_invitation_atomic", {
      p_actor_user_id: user.id, p_invitation_id: invitationId,
      p_is_rewario_admin: isRewarioAdmin, p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "22023") return badRequestResponse("Only a pending invitation can be revoked.", { requestId: context.requestId });
      if (result.error.code === "42501") return forbiddenResponse("You are not authorised to revoke this invitation.", { requestId: context.requestId });
      throw new Error("The merchant invitation could not be revoked.");
    }
    const record = Array.isArray(result.data) ? result.data[0] : result.data;
    return successResponse({ invitation: record }, "Merchant invitation revoked.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  return badRequestResponse("Unsupported merchant team action.", { requestId: context.requestId });
}, { functionName: "admin-merchant-memberships", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
