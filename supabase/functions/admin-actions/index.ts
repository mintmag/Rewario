/**
 * The former catch-all administrator action router is intentionally retired.
 * Rewario uses narrowly scoped endpoints with independent RBAC, validation,
 * idempotency and audit contracts. This route performs no privileged action.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { notFoundResponse } from "../_shared/response.ts";

const handler = createEdgeHandler((_request, context) =>
  notFoundResponse("This administration route is no longer used. Open the relevant administration workspace instead.", {
    requestId: context.requestId,
    code: "ADMIN_ACTION_ROUTE_RETIRED",
  }), { functionName: "admin-actions", allowedMethods: ["POST"] });

Deno.serve(handler);
