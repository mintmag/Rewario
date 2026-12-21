import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { createdResponse, successResponse } from "../_shared/response.ts";
import { assertAllowedKeys, assertObject, parseJsonRequest, ValidationError } from "../_shared/validation.ts";

const READ_POLICY = { name: "admin-pricing-change-read", limit: 60, windowSeconds: 900 };
const WRITE_POLICY = { name: "admin-pricing-change-write", limit: 12, windowSeconds: 900 };
const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_pricing", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: request.method === "GET" ? READ_POLICY : WRITE_POLICY, identifier: getUserRateLimitIdentifier(user.id), store: createSupabaseRateLimitStore(service) });

  if (request.method === "GET") {
    const { data, error } = await service.from("pricing_rule_change_requests")
      .select("id,request_reference,requested_by,request_status,proposed_rule,decision_note,approved_rule_id,created_at,reviewed_at")
      .order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error("Pricing change requests could not be loaded.");
    const requests = (data || []).map((item) => ({
      id: item.id,
      reference: item.request_reference,
      status: item.request_status,
      proposal: item.proposed_rule,
      decisionNote: item.decision_note,
      approvedRuleId: item.approved_rule_id,
      createdAt: item.created_at,
      reviewedAt: item.reviewed_at,
      canReview: item.requested_by !== user.id,
      submittedByCurrentUser: item.requested_by === user.id,
    }));
    return successResponse({ requests }, "Pricing change requests loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const body = await parseJsonRequest(request, 24 * 1024);
  assertObject(body);
  assertAllowedKeys(body, ["proposal"]);
  const proposal = body.proposal;
  assertObject(proposal);
  assertAllowedKeys(proposal, ["rule", "components"]);
  assertObject(proposal.rule);
  if (!Array.isArray(proposal.components) || proposal.components.length < 1 || proposal.components.length > 30) {
    throw new ValidationError("A pricing proposal must include between 1 and 30 components.");
  }
  const rule = proposal.rule as Record<string, unknown>;
  const allowedRuleKeys = ["rule_code","rule_name","description","category_id","country_code","state_code","city_code","currency_code","pricing_method","base_amount_minor","minimum_amount_minor","maximum_amount_minor","priority","valid_from","valid_until"];
  for (const key of Object.keys(rule)) if (!allowedRuleKeys.includes(key)) throw new ValidationError("The pricing proposal contains an unsupported rule field.");
  const safeComponents = proposal.components.map((value: unknown) => {
    assertObject(value);
    assertAllowedKeys(value, ["component_id","calculation_order","amount_minor","minimum_amount_minor","maximum_amount_minor","is_mandatory"]);
    return value;
  });
  const safeProposal = { rule, components: safeComponents };
  const { data, error } = await service.rpc("submit_pricing_rule_change", {
    p_requested_by: user.id,
    p_proposed_rule: safeProposal,
  });
  if (error || !Array.isArray(data) || !data[0]?.request_id) {
    throw Object.assign(new Error("The pricing proposal could not be submitted. Check the rule details and try again."), { status: 422, code: "PRICING_PROPOSAL_REJECTED" });
  }
  const result = data[0];
  try {
    await createAuditService(service).record({
      category: "pricing",
      action: "created",
      outcome: "pending",
      actor: { type: "admin", id: user.id },
      resource: { type: "pricing_rule", id: result.request_id, name: result.request_reference },
      description: "A pricing rule proposal was submitted for independent review.",
      request: { requestId: context.requestId, method: "POST", path: "/admin-pricing-changes" },
      metadata: { requestReference: result.request_reference, componentCount: safeComponents.length },
    });
  } catch (auditError) {
    context.logger.error("Pricing proposal audit could not be persisted.", auditError);
  }
  return createdResponse({ id: result.request_id, reference: result.request_reference, status: "pending_approval" }, "Pricing proposal submitted for independent review.", { requestId: context.requestId });
}, { functionName: "admin-pricing-changes", allowedMethods: ["GET", "POST"] });
Deno.serve(handler);
