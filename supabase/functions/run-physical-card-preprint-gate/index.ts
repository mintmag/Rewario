/**
 * Runs the final transactional eligibility gate for an integrity-verified
 * physical-card PDF. A pass is an audited preflight only, never dispatch.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, jsonResponse } from "../_shared/response.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "run_physical_card_preprint_gate", service, {
    scopeType: "global", scopeId: "*",
  });

  const body = await parseJsonRequest(request, 2048);
  if (!body || Object.keys(body).some((key) => key !== "artifact_id") ||
      typeof body.artifact_id !== "string" || !UUID.test(body.artifact_id)) {
    throw new ValidationError("The pre-print gate request is invalid.", [
      { path: "artifact_id", message: "Provide a valid registered production artifact identifier." },
    ]);
  }

  const result = await service.rpc("run_physical_card_preprint_gate", {
    p_staff_user_id: user.id,
    p_artifact_id: body.artifact_id,
    p_request_id: context.requestId,
  });
  if (result.error) {
    if (["40001", "42501", "P0002", "55000"].includes(result.error.code ?? "")) {
      return conflictResponse("Pre-print eligibility is blocked. Resolve the recorded order, approval, stock or integrity issue before retrying.", {
        requestId: context.requestId,
      });
    }
    throw new Error("The pre-print eligibility gate could not be completed.");
  }

  return jsonResponse({
    success: true,
    message: "All pre-print eligibility checks passed. This is not printer dispatch or permission to transfer the file.",
    data: result.data,
    dispatch_authorized: false,
    printer_queue_created: false,
  }, { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "run-physical-card-preprint-gate", allowedMethods: ["POST"] });

Deno.serve(handler);
