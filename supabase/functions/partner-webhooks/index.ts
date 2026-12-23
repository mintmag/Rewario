/**
 * Generic partner callbacks are not accepted here yet.
 *
 * Each approved provider must receive a dedicated signature-verifying
 * adapter, replay protection, event allow-list, durable idempotency and
 * transaction-specific reconciliation. This endpoint deliberately performs
 * no callback parsing or state mutation until those contracts are approved.
 */
import { createUnavailableEndpoint } from "../_shared/unavailable-endpoint.ts";

Deno.serve(createUnavailableEndpoint({
  functionName: "partner-webhooks",
  featureCode: "PARTNER_WEBHOOK_NOT_CONFIGURED",
  message: "This partner connection is not configured to receive callbacks.",
}));
