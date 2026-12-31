/**
 * Staff-only, read-only inspection of private physical-card production metadata.
 * Does not issue a signed URL, expose a storage path, or return PDF bytes.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { jsonResponse, conflictResponse } from "../_shared/response.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "view_physical_card_production_artifacts", service, {
    scopeType: "global", scopeId: "*",
  });

  const body = await parseJsonRequest(request, 2048);
  if (!body || Object.keys(body).some((key) => key !== "artifact_id") ||
      typeof body.artifact_id !== "string" || !UUID.test(body.artifact_id)) {
    throw new ValidationError("The artifact inspection request is invalid.", [
      { path: "artifact_id", message: "Provide a valid production artifact identifier." },
    ]);
  }

  const result = await service.rpc("inspect_physical_card_production_artifact", {
    p_staff_user_id: user.id,
    p_artifact_id: body.artifact_id,
    p_request_id: context.requestId,
  });
  if (result.error) {
    if (["42501", "P0002"].includes(result.error.code ?? "")) {
      return conflictResponse("This artifact is unavailable for your account or is no longer accessible.", {
        requestId: context.requestId,
      });
    }
    throw new Error("The production artifact metadata could not be inspected.");
  }
  return jsonResponse({
    success: true,
    data: result.data,
    access_audited: true,
    pdf_download_available: false,
    print_dispatch_enabled: false,
  }, { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "inspect-physical-card-production-artifact", allowedMethods: ["POST"] });

Deno.serve(handler);
