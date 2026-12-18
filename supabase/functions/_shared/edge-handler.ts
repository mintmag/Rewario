/**
 * Rewario — Standard Edge Function Runtime
 *
 * Shared wrapper for Supabase Edge Function entry points.
 * It centralises preflight handling, method allow-lists, request IDs,
 * structured request logging, safe error responses and response headers.
 *
 * This wrapper does not authenticate or authorise users. Each handler must
 * perform its own verified authentication, permission and business checks.
 */

import {
  handleCorsPreflightRequest,
  REWARIO_CORS_OPTIONS,
  withCorsHeaders,
  type CorsOptions,
} from "./cors.ts";
import { handleApiError, methodNotAllowedResponse } from "./response.ts";
import { getRequestCorrelationId, logger, type RewarioLogger } from "./logger.ts";

export interface EdgeRequestContext {
  requestId: string;
  logger: RewarioLogger;
}

export type EdgeRequestHandler = (
  request: Request,
  context: EdgeRequestContext,
) => Response | Promise<Response>;

export interface EdgeHandlerOptions {
  functionName: string;
  allowedMethods?: readonly string[];
  cors?: CorsOptions;
}

const DEFAULT_ALLOWED_METHODS = ["POST"];

function validateAllowedMethods(
  methods: readonly string[],
): string[] {
  if (
    methods.length === 0 ||
    methods.some((method) =>
      typeof method !== "string" ||
      !/^[A-Z]+$/.test(method) ||
      method === "OPTIONS"
    )
  ) {
    throw new Error("Edge Function allowed methods are invalid.");
  }

  return [...new Set(methods)];
}

function addStandardHeaders(
  response: Response,
  requestId: string,
): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Request-ID", requestId);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Wraps a business handler in the standard Rewario Edge Function runtime.
 *
 * Authentication, permission checks, rate limiting, idempotency and audit
 * recording remain explicit responsibilities of the individual handler.
 */
export function createEdgeHandler(
  handler: EdgeRequestHandler,
  options: EdgeHandlerOptions,
): (request: Request) => Promise<Response> {
  if (
    !options ||
    typeof options.functionName !== "string" ||
    options.functionName.trim().length === 0
  ) {
    throw new Error("A valid Edge Function name is required.");
  }

  const allowedMethods = validateAllowedMethods(
    options.allowedMethods ?? DEFAULT_ALLOWED_METHODS,
  );

  const corsOptions: CorsOptions = {
    ...REWARIO_CORS_OPTIONS,
    ...(options.cors ?? {}),
    allowedMethods: options.cors?.allowedMethods ??
      [...allowedMethods, "OPTIONS"],
  };

  return async (request: Request): Promise<Response> => {
    const requestId = getRequestCorrelationId(request);

    const preflight = handleCorsPreflightRequest(
      request,
      corsOptions,
    );

    if (preflight) {
      return addStandardHeaders(
        withCorsHeaders(preflight, request, corsOptions),
        requestId,
      );
    }

    if (!allowedMethods.includes(request.method.toUpperCase())) {
      const response = methodNotAllowedResponse(
        [...allowedMethods, "OPTIONS"],
        { requestId },
      );

      return withCorsHeaders(
        addStandardHeaders(response, requestId),
        request,
        corsOptions,
      );
    }

    const requestLogger = logger.child({
      requestId,
      functionName: options.functionName,
      operation: request.method.toUpperCase(),
    });

    try {
      const response = await handler(request, {
        requestId,
        logger: requestLogger,
      });

      if (!(response instanceof Response)) {
        throw new Error("Edge Function handler did not return a Response.");
      }

      return withCorsHeaders(
        addStandardHeaders(response, requestId),
        request,
        corsOptions,
      );
    } catch (error) {
      requestLogger.error("Edge Function request failed.", error);

      const response = handleApiError(error, { requestId });

      return withCorsHeaders(
        addStandardHeaders(response, requestId),
        request,
        corsOptions,
      );
    }
  };
}
