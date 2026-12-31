/**
 * Product-specific gifting is withheld until a server-owned product
 * restriction, quote, inventory reservation and redemption contract exists.
 * This endpoint never converts a normal value gift into a product order.
 */
import { createUnavailableEndpoint } from "../_shared/unavailable-endpoint.ts";

Deno.serve(createUnavailableEndpoint({
  functionName: "gift-this",
  featureCode: "GIFT_PRODUCT_RESTRICTION_NOT_AVAILABLE",
  message: "Product-specific gifting is not available yet. Rewario Gifts remains value-first.",
}));
