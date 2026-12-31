/**
 * Inbound notification-response processing is withheld until an approved
 * channel supplies a verifiable event identity, recipient-consent context,
 * replay protection and a persisted response contract.
 * No inbound message is trusted or used to change gift/order state here.
 */
import { createUnavailableEndpoint } from "../_shared/unavailable-endpoint.ts";

Deno.serve(createUnavailableEndpoint({
  functionName: "process-notification-response",
  featureCode: "NOTIFICATION_RESPONSE_NOT_CONFIGURED",
  message: "Inbound notification responses are not enabled.",
}));
