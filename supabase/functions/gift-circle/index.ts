/**
 * Gift Circle / Ajo is deliberately deferred from the current Rewario launch.
 * No contribution, custody, rotation, payout or default-handling operation
 * is accepted by this endpoint.
 */
import { createUnavailableEndpoint } from "../_shared/unavailable-endpoint.ts";

Deno.serve(createUnavailableEndpoint({
  functionName: "gift-circle",
  featureCode: "GIFT_CIRCLE_DEFERRED",
  message: "Gift Circle is not available at this time.",
  allowedMethods: ["GET", "POST"],
}));
