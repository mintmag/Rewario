/**
 * Internal delivery worker boundary.
 *
 * Delivery state must only advance from an authorised, idempotent operation
 * with a parcel/fulfilment identity and immutable custody checkpoint. The
 * existing read-only operations queue is not a dispatch processor.
 * No delivery job is claimed or mutated by this disabled endpoint.
 */
import { createUnavailableEndpoint } from "../_shared/unavailable-endpoint.ts";

Deno.serve(createUnavailableEndpoint({
  functionName: "process-delivery",
  featureCode: "DELIVERY_WORKER_NOT_CONFIGURED",
  message: "Delivery processing is not enabled. No delivery action was performed.",
}));
