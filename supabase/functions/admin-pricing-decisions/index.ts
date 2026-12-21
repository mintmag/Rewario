import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { successResponse } from "../_shared/response.ts";
import { assertAllowedKeys, assertObject, parseJsonRequest, requiredString, ValidationError } from "../_shared/validation.ts";

const POLICY = { name: "admin-pricing-decision", limit: 12, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_pricing", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: getUserRateLimitIdentifier(user.id), store: createSupabaseRateLimitStore(service) });
  const body = await parseJsonRequest(request, 8 * 1024);
  assertObject(body);
  assertAllowedKeys(body, ["request_id","decision","decision_note"]);
  const requestId = requiredString(body, "request_id", { minLength: 36, maxLength: 36 });
  if (!UUID.test(requestId)) throw new ValidationError("Choose a valid pricing request.");
  const decision = requiredString(body, "decision", { minLength: 6, maxLength: 6 });
  if (decision !== "approve" && decision !== "reject") throw new ValidationError("Choose approve or reject.");
  const note = typeof body.decision_note === "string" ? body.decision_note.trim() : "";
  if (note.length > 1000 || (decision === "reject" && note.length < 5)) throw new ValidationError("A rejection reason of at least five characters is required.");
  const { data, error } = await service.rpc("decide_pricing_rule_change", {
    p_request_id: requestId,
    p_reviewed_by: user.id,
    p_decision: decision,
    p_decision_note: note || null,
  });
  if (error || !Array.isArray(data) || !data[0]) {
    const message = error?.message?.includes("MAKER_CHECKER") ? "You cannot approve or reject a proposal you submitted." : "This pricing request could not be reviewed. It may already have been decided.";
    throw Object.assign(new Error(message), { status: 409, code: "PRICING_DECISION_CONFLICT" });
  }
  const result = data[0];
  try {
    await createAuditService(service).record({
      category: "pricing",
      action: decision === "approve" ? "approved" : "rejected",
      outcome: "success",
      actor: { type: "admin", id: user.id },
      resource: { type: "pricing_rule", id: requestId },
      description: decision === "approve" ? "A pricing rule proposal was approved by an independent administrator." : "A pricing rule proposal was rejected by an independent administrator.",
      request: { requestId: context.requestId, method: "POST", path: "/admin-pricing-decisions" },
      metadata: { approvedRuleId: result.approved_rule_id ?? null },
    });
  } catch (auditError) {
    context.logger.error("Pricing decision audit could not be persisted.", auditError);
  }
  return successResponse({ id: result.request_id, status: result.request_status, approvedRuleId: result.approved_rule_id }, decision === "approve" ? "Pricing rule approved and activated." : "Pricing proposal rejected.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-pricing-decisions", allowedMethods: ["POST"] });
Deno.serve(handler);
