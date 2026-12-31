/**
 * Recipient voice-call escalation is not enabled.
 *
 * Before activation, the workflow requires recorded recipient contact consent,
 * quiet-hour checks, attempt limits, opt-out handling, an approved voice
 * provider and a callback/reconciliation contract. No call is placed here.
 */
import { createUnavailableEndpoint } from "../_shared/unavailable-endpoint.ts";

Deno.serve(createUnavailableEndpoint({
  functionName: "send-voice-call",
  featureCode: "VOICE_CALL_PROVIDER_NOT_CONFIGURED",
  message: "Voice-call delivery is not available yet. No call was placed.",
}));
