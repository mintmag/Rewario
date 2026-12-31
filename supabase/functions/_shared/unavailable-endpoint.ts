/**
 * Explicitly unavailable integration boundary.
 *
 * This is not a fake provider or a success simulator. It returns a stable
 * unavailable response until the required schema, authorisation, provider
 * contract and operational controls have been implemented and approved.
 */
import { createEdgeHandler } from "./edge-handler.ts";
import { serviceUnavailableResponse } from "./response.ts";

export function createUnavailableEndpoint(options: {
  functionName: string;
  featureCode: string;
  message: string;
  allowedMethods?: readonly string[];
}): (request: Request) => Promise<Response> {
  if (!/^[A-Z][A-Z0-9_]{2,80}$/.test(options.featureCode)) {
    throw new Error("Unavailable feature code is invalid.");
  }
  return createEdgeHandler((_request, context) =>
    serviceUnavailableResponse(options.message, {
      requestId: context.requestId,
      code: options.featureCode,
      cacheControl: "no-store",
    }), {
      functionName: options.functionName,
      allowedMethods: options.allowedMethods ?? ["POST"],
    });
}
