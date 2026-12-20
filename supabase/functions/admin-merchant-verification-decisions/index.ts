import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requireAnyPermission, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, conflictResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-merchant-verification-decisions", limit: 30, windowSeconds: 900 };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASONS = new Set([
  "identity_confirmed", "documents_satisfactory", "legal_identity_mismatch",
  "invalid_documents", "business_ineligible", "duplicate_merchant",
  "risk_concern", "unable_to_verify", "other",
]);

function firstRecord(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return value[0] && typeof value[0] === "object" ? value[0] as Record<string, unknown> : null;
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

async function hashPayload(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}


async function readJsonBodyBounded(request: Request, maximumBytes: number): Promise<string> {
  if (!request.body) throw new Error("A JSON body is required.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new Error("The decision request is too large.");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function actor(request: Request) {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const roleSnapshot = authorization.isSuperAdmin
    ? "super_admin"
    : authorization.roles.map((role) => role.roleKey).sort().join(",") || "delegated_verification_operator";
  return { user, service, authorization, roleSnapshot };
}

const handler = createEdgeHandler(async (request, context) => {
  const { user, service, authorization, roleSnapshot } = await actor(request);

  if (request.method === "GET") {
    await requireAnyPermission(user.id, [
      "manage_marketplace",
      "propose_marketplace_verification_decisions",
      "approve_marketplace_verification_decisions",
    ], service, { scopeType: "global", scopeId: "*" });

    const caseId = new URL(request.url).searchParams.get("caseId") ?? "";
    if (!UUID_PATTERN.test(caseId)) {
      return badRequestResponse("A valid verification case ID is required.", { requestId: context.requestId });
    }
    const caseResult = await service.from("marketplace_merchant_verification_cases")
      .select("id,case_reference,case_status,merchant_id,opened_by_admin_user_id,decided_at,decision_admin_user_id,decision_reason_code,private_review_summary")
      .eq("id", caseId).maybeSingle();
    if (caseResult.error) throw new Error("The verification case could not be loaded.");
    if (!caseResult.data) return badRequestResponse("The verification case was not found.", { requestId: context.requestId });

    const proposalResult = await service.from("marketplace_merchant_verification_decision_proposals")
      .select("id,proposal_reference,verification_case_id,proposed_outcome,reason_code,decision_summary,proposal_status,proposed_by_admin_user_id,proposed_at,reviewed_by_admin_user_id,reviewed_at,reviewer_note")
      .eq("verification_case_id", caseId)
      .order("proposed_at", { ascending: false }).limit(10);
    if (proposalResult.error) throw new Error("Verification decision proposals could not be loaded.");

    return successResponse({
      verificationCase: {
        id: caseResult.data.id,
        reference: caseResult.data.case_reference,
        status: caseResult.data.case_status,
        merchantId: caseResult.data.merchant_id,
        openedBy: caseResult.data.opened_by_admin_user_id,
        decidedAt: caseResult.data.decided_at,
        decidedBy: caseResult.data.decision_admin_user_id,
        decisionReasonCode: caseResult.data.decision_reason_code,
        privateReviewSummary: caseResult.data.private_review_summary,
      },
      proposals: proposalResult.data ?? [],
      capabilities: {
        canPropose: authorization.isSuperAdmin || authorization.permissions.includes("propose_marketplace_verification_decisions"),
        canApprove: authorization.isSuperAdmin || authorization.permissions.includes("approve_marketplace_verification_decisions"),
      },
      makerCheckerRequired: true,
      activationSeparate: true,
    }, "Merchant verification decision workflow loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const action = request.headers.get("X-Rewario-Action") ?? "";
  if (action !== "propose" && action !== "review") {
    return badRequestResponse("Choose a supported verification decision action.", { requestId: context.requestId });
  }
  if ((request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    return badRequestResponse("The decision request must use application/json.", { requestId: context.requestId });
  }
  let raw: string;
  try { raw = await readJsonBodyBounded(request, 8192); } catch (error) {
    return badRequestResponse(error instanceof Error ? error.message : "The decision request could not be read.", { requestId: context.requestId });
  }
  let body: unknown;
  try { body = JSON.parse(raw); } catch {
    return badRequestResponse("A valid JSON decision request is required.", { requestId: context.requestId });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequestResponse("The decision request is invalid.", { requestId: context.requestId });
  }
  const value = body as Record<string, unknown>;

  if (action === "propose") {
    await requirePermission(user.id, "propose_marketplace_verification_decisions", service, { scopeType: "global", scopeId: "*" });
    if (Object.keys(value).some((key) => !["caseId", "outcome", "reasonCode", "summary"].includes(key)) ||
        typeof value.caseId !== "string" || !UUID_PATTERN.test(value.caseId) ||
        (value.outcome !== "verified" && value.outcome !== "rejected") ||
        typeof value.reasonCode !== "string" || !REASONS.has(value.reasonCode) ||
        typeof value.summary !== "string" || value.summary.trim().length < 20 || value.summary.trim().length > 2000) {
      return badRequestResponse("The verification decision proposal fields are invalid.", { requestId: context.requestId });
    }
    const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
    if (!UUID_PATTERN.test(idempotencyKey)) {
      return badRequestResponse("A valid Idempotency-Key UUID is required.", { requestId: context.requestId });
    }
    const normalized = {
      caseId: value.caseId,
      outcome: value.outcome,
      reasonCode: value.reasonCode,
      summary: value.summary.trim(),
    };
    const payloadHash = await hashPayload(normalized);
    const result = await service.rpc("create_marketplace_merchant_verification_decision_proposal", {
      p_admin_user_id: user.id,
      p_admin_role_snapshot: roleSnapshot,
      p_idempotency_key: idempotencyKey,
      p_payload_hash: payloadHash,
      p_verification_case_id: normalized.caseId,
      p_proposed_outcome: normalized.outcome,
      p_reason_code: normalized.reasonCode,
      p_decision_summary: normalized.summary,
      p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "22023") return badRequestResponse("The case or decision proposal is not eligible. Review the evidence and case status.", { requestId: context.requestId });
      if (result.error.code === "23505") return conflictResponse("A pending decision proposal already exists for this case. Review or return it before proposing another.", { requestId: context.requestId });
      throw new Error("The verification decision proposal could not be created.");
    }
    const record = firstRecord(result.data);
    if (!record || typeof record.proposal_id !== "string") throw new Error("The decision proposal returned an invalid result.");
    return successResponse({
      proposalId: record.proposal_id,
      reference: record.proposal_reference,
      status: record.proposal_status,
      created: record.created === true,
      nextStep: "A different authorised checker must approve or return this proposal. Merchant activation remains separate.",
    }, record.created === true ? "Verification decision proposed for independent approval." : "Existing decision proposal returned safely.", {
      requestId: context.requestId, cacheControl: "no-store", status: record.created === true ? 201 : 200,
    });
  }

  if (action === "review") {
    await requirePermission(user.id, "approve_marketplace_verification_decisions", service, { scopeType: "global", scopeId: "*" });
    if (Object.keys(value).some((key) => !["proposalId", "decision", "note"].includes(key)) ||
        typeof value.proposalId !== "string" || !UUID_PATTERN.test(value.proposalId) ||
        (value.decision !== "approve" && value.decision !== "return") ||
        (value.note !== undefined && value.note !== null &&
          (typeof value.note !== "string" || value.note.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value.note))) ||
        (value.decision === "return" && (typeof value.note !== "string" || value.note.trim().length < 10))) {
      return badRequestResponse("The checker decision fields are invalid.", { requestId: context.requestId });
    }
    const result = await service.rpc("review_marketplace_merchant_verification_decision_proposal", {
      p_reviewer_admin_user_id: user.id,
      p_admin_role_snapshot: roleSnapshot,
      p_proposal_id: value.proposalId,
      p_review_action: value.decision,
      p_reviewer_note: typeof value.note === "string" ? value.note.trim() : null,
      p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "42501") return forbiddenResponse("The proposal maker and case opener cannot approve this decision.", { requestId: context.requestId });
      if (result.error.code === "22023") return badRequestResponse("The proposal or verification case is no longer eligible for this action.", { requestId: context.requestId });
      throw new Error("The independent verification review could not be recorded.");
    }
    const record = firstRecord(result.data);
    if (!record || typeof record.proposal_id !== "string") throw new Error("The checker review returned an invalid result.");
    return successResponse({
      proposalId: record.proposal_id,
      proposalStatus: record.proposal_status,
      verificationCaseId: record.verification_case_id,
      caseStatus: record.case_status,
      verificationStatus: record.verification_status,
      merchantStatus: record.merchant_status,
      activationSeparate: true,
    }, record.proposal_status === "returned" ? "Decision proposal returned for further review." : "Independent verification decision approved. Merchant activation remains pending.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  return badRequestResponse("Choose a supported verification decision action.", { requestId: context.requestId });
}, { functionName: "admin-merchant-verification-decisions", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
