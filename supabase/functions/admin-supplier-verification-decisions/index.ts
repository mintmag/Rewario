import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requireAnyPermission, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-supplier-verification-decisions", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASONS = new Set(["identity_confirmed","documents_satisfactory","legal_identity_mismatch","invalid_documents","business_ineligible","duplicate_supplier","risk_concern","unable_to_verify","other"]);

async function readBounded(request: Request): Promise<Record<string, unknown>> {
  if (!request.body) throw new Error("A JSON body is required.");
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      total += part.value.byteLength;
      if (total > 8192) { await reader.cancel(); throw new Error("The decision request is too large."); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("A valid JSON object is required.");
  return parsed as Record<string, unknown>;
}
async function hash(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
}
const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });
  const auth = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const roleSnapshot = auth.isSuperAdmin ? "super_admin" : auth.roles.map(r => r.roleKey).sort().join(",") || "delegated_supplier_operator";

  if (request.method === "GET") {
    await requireAnyPermission(user.id, ["manage_suppliers","review_suppliers","propose_supplier_verification_decisions","approve_supplier_verification_decisions"], service, { scopeType: "global", scopeId: "*" });
    const caseId = new URL(request.url).searchParams.get("caseId") ?? "";
    if (!UUID.test(caseId)) return badRequestResponse("A valid supplier verification case ID is required.", { requestId: context.requestId });
    const caseResult = await service.from("supplier_verification_cases")
      .select("id,case_reference,case_status,supplier_id,opened_by,decided_at,decided_by,decision_reason,private_review_notes")
      .eq("id",caseId).maybeSingle();
    if (caseResult.error) throw new Error("Supplier verification case could not be loaded.");
    if (!caseResult.data) return badRequestResponse("Supplier verification case was not found.", { requestId: context.requestId });
    const proposalResult = await service.from("supplier_verification_decision_proposals")
      .select("id,proposal_reference,verification_case_id,proposed_outcome,reason_code,decision_summary,proposal_status,proposed_by_admin_user_id,proposed_at,reviewed_by_admin_user_id,reviewed_at,reviewer_note")
      .eq("verification_case_id",caseId).order("proposed_at",{ascending:false}).limit(10);
    if (proposalResult.error) throw new Error("Supplier decision proposals could not be loaded.");
    return successResponse({
      verificationCase: caseResult.data, proposals: proposalResult.data ?? [],
      capabilities: {
        canPropose: auth.isSuperAdmin || auth.permissions.includes("propose_supplier_verification_decisions"),
        canApprove: auth.isSuperAdmin || auth.permissions.includes("approve_supplier_verification_decisions")
      },
      makerCheckerRequired: true, agreementAndActivationSeparate: true
    },"Supplier verification decision workflow loaded.",{requestId:context.requestId,cacheControl:"no-store"});
  }

  if (request.method !== "POST") return badRequestResponse("Use GET or POST.",{requestId:context.requestId});
  if ((request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json")
    return badRequestResponse("The decision request must use application/json.",{requestId:context.requestId});
  let body: Record<string,unknown>;
  try { body=await readBounded(request); } catch(e) { return badRequestResponse(e instanceof Error ? e.message : "Invalid request body.",{requestId:context.requestId}); }
  const action=request.headers.get("X-Rewario-Action") ?? "";
  if (action==="propose") {
    await requirePermission(user.id,"propose_supplier_verification_decisions",service,{scopeType:"global",scopeId:"*"});
    const caseId=String(body.caseId ?? ""), key=String(body.idempotencyKey ?? ""), outcome=String(body.outcome ?? ""), reason=String(body.reasonCode ?? ""), summary=String(body.summary ?? "").trim();
    if (!UUID.test(caseId)||!UUID.test(key)||!["verified","rejected"].includes(outcome)||!REASONS.has(reason)||summary.length<20||summary.length>2000)
      return badRequestResponse("Provide a valid case, idempotency key, outcome, reason and 20–2000 character decision summary.",{requestId:context.requestId});
    const canonical={caseId,outcome,reasonCode:reason,summary};
    const result=await service.rpc("create_supplier_verification_decision_proposal",{
      p_admin_user_id:user.id,p_admin_role_snapshot:roleSnapshot,p_idempotency_key:key,
      p_payload_hash:await hash(canonical),p_verification_case_id:caseId,p_proposed_outcome:outcome,
      p_reason_code:reason,p_decision_summary:summary,p_request_id:context.requestId
    });
    if(result.error) return badRequestResponse("The supplier decision proposal could not be created. Check that the case and evidence meet the verification requirements.",{requestId:context.requestId});
    return successResponse({proposal:result.data?.[0] ?? null},"Supplier verification proposal submitted for independent checking.",{requestId:context.requestId});
  }
  if (action==="review") {
    await requirePermission(user.id,"approve_supplier_verification_decisions",service,{scopeType:"global",scopeId:"*"});
    const proposalId=String(body.proposalId ?? ""), reviewAction=String(body.action ?? ""), note=String(body.note ?? "").trim();
    if(!UUID.test(proposalId)||!["approve","return"].includes(reviewAction)||(reviewAction==="return"&&note.length<10)||note.length>1000)
      return badRequestResponse("Provide a valid proposal, review action and reviewer note (at least 10 characters when returning).",{requestId:context.requestId});
    const result=await service.rpc("review_supplier_verification_decision_proposal",{
      p_reviewer_admin_user_id:user.id,p_admin_role_snapshot:roleSnapshot,p_proposal_id:proposalId,
      p_review_action:reviewAction,p_reviewer_note:note||null,p_request_id:context.requestId
    });
    if(result.error) return badRequestResponse("The supplier decision could not be reviewed. The proposal may be stale or you may be its maker/case opener.",{requestId:context.requestId});
    return successResponse({decision:result.data?.[0] ?? null},"Supplier verification proposal reviewed.",{requestId:context.requestId});
  }
  return badRequestResponse("Choose the propose or review action.",{requestId:context.requestId});
}, { functionName: "admin-supplier-verification-decisions", allowedMethods: ["GET", "POST"] });
Deno.serve(handler);
