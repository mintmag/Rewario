
/**
 * REWARIO
 * Shared Edge Function Response Handling
 *
 * Responsibilities:
 * - Standardise API response structures.
 * - Generate successful and error responses.
 * - Apply consistent HTTP status codes.
 * - Include request correlation identifiers.
 * - Safely serialize BigInt monetary values.
 * - Apply standard security response headers.
 *
 * SECURITY:
 * Never expose stack traces, internal database details,
 * credentials, access tokens or private gift secrets.
 */

export interface ApiSuccessResponse<T> {
  success: true;
  message: string;
  data: T;
  requestId?: string;
}

export interface ApiErrorDetail {
  code: string;
  message: string;
  details?: unknown;
}

export interface ApiFailureResponse {
  success: false;
  message: string;
  error: ApiErrorDetail;
  requestId?: string;
}

export interface ResponseOptions {
  status?: number;
  headers?: HeadersInit;
  requestId?: string;
  cacheControl?: string;
}

export interface ErrorResponseOptions
  extends ResponseOptions {
  code?: string;
  details?: unknown;
  exposeMessage?: boolean;
}

const DEFAULT_CACHE_CONTROL = "no-store";

const DEFAULT_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": DEFAULT_CACHE_CONTROL,
};

const VALID_HTTP_STATUSES = new Set([
  200, 201, 202, 204, 206,
  301, 302, 304, 307, 308,
  400, 401, 403, 404, 405, 406,
  408, 409, 410, 413, 415, 422,
  423, 424, 425, 428, 429,
  500, 501, 502, 503, 504,
]);

function validateStatus(status: number): void {
  if (
    !Number.isInteger(status) ||
    status < 200 ||
    status > 599
  ) {
    throw new Error("Invalid HTTP response status.");
  }
}

function createHeaders(
  options: ResponseOptions = {},
): Headers {
  const headers = new Headers(
    DEFAULT_SECURITY_HEADERS,
  );

  headers.set(
    "Content-Type",
    "application/json; charset=utf-8",
  );

  if (options.cacheControl) {
    headers.set(
      "Cache-Control",
      options.cacheControl,
    );
  }

  if (options.requestId) {
    headers.set(
      "X-Request-ID",
      options.requestId,
    );
  }

  if (options.headers) {
    const suppliedHeaders = new Headers(
      options.headers,
    );

    suppliedHeaders.forEach((value, key) => {
      headers.set(key, value);
    });
  }

  return headers;
}

/**
 * Safely convert supported values to JSON.
 *
 * BigInt values are converted to decimal strings.
 * This is important when returning monetary values
 * calculated using the shared money.ts module.
 *
 * Financial amounts should still have explicit
 * currency and minor-unit fields in API contracts.
 */
function safeJsonStringify(
  value: unknown,
): string {
  try {
    const serialized = JSON.stringify(
      value,
      (_key, item: unknown) => {
        if (typeof item === "bigint") {
          return item.toString();
        }

        return item;
      },
    );

    if (serialized === undefined) {
      throw new Error("Response cannot be serialized.");
    }

    return serialized;
  } catch {
    throw new Error(
      "Unable to serialize API response.",
    );
  }
}

/**
 * Build a JSON HTTP response.
 */
export function jsonResponse<T>(
  body: T,
  options: ResponseOptions = {},
): Response {
  const status = options.status ?? 200;

  validateStatus(status);

  if (status === 204 || status === 304) {
    throw new Error(
      "Use noContentResponse for bodyless HTTP responses.",
    );
  }

  const serialized = safeJsonStringify(body);

  return new Response(serialized, {
    status,
    headers: createHeaders(options),
  });
}

/**
 * Return a successful API response.
 */
export function successResponse<T>(
  data: T,
  message = "Request completed successfully.",
  options: ResponseOptions = {},
): Response {
  const body: ApiSuccessResponse<T> = {
    success: true,
    message,
    data,
  };

  if (options.requestId) {
    body.requestId = options.requestId;
  }

  return jsonResponse(body, {
    ...options,
    status: options.status ?? 200,
  });
}

/**
 * Return an HTTP 201 Created response.
 */
export function createdResponse<T>(
  data: T,
  message = "Resource created successfully.",
  options: ResponseOptions = {},
): Response {
  return successResponse(data, message, {
    ...options,
    status: 201,
  });
}

/**
 * Return an HTTP 202 Accepted response.
 */
export function acceptedResponse<T>(
  data: T,
  message = "Request accepted for processing.",
  options: ResponseOptions = {},
): Response {
  return successResponse(data, message, {
    ...options,
    status: 202,
  });
}

/**
 * Return a standard API error response.
 */
export function errorResponse(
  message: string,
  options: ErrorResponseOptions = {},
): Response {
  const status = options.status ?? 500;

  validateStatus(status);

  if (
    status === 204 ||
    status === 304
  ) {
    throw new Error(
      "A bodyless status cannot contain an API error response.",
    );
  }

  const exposeMessage =
    options.exposeMessage ?? status < 500;

  const safeMessage = exposeMessage
    ? message
    : "An unexpected error occurred. Please try again later.";

  const body: ApiFailureResponse = {
    success: false,
    message: safeMessage,
    error: {
      code: options.code ?? "REQUEST_FAILED",
      message: safeMessage,
    },
  };

  if (
    options.details !== undefined &&
    status < 500
  ) {
    body.error.details = options.details;
  }

  if (options.requestId) {
    body.requestId = options.requestId;
  }

  return jsonResponse(body, {
    ...options,
    status,
  });
}

/**
 * Return a standard HTTP 400 response.
 */
export function badRequestResponse(
  message = "The request is invalid.",
  options: ErrorResponseOptions = {},
): Response {
  return errorResponse(message, {
    ...options,
    status: 400,
    code: options.code ?? "BAD_REQUEST",
  });
}

/**
 * Return a standard HTTP 401 response.
 */
export function unauthorizedResponse(
  message = "Authentication is required.",
  options: ErrorResponseOptions = {},
): Response {
  return errorResponse(message, {
    ...options,
    status: 401,
    code: options.code ?? "UNAUTHORIZED",
  });
}

/**
 * Return a standard HTTP 403 response.
 */
export function forbiddenResponse(
  message = "You are not authorised to perform this action.",
  options: ErrorResponseOptions = {},
): Response {
  return errorResponse(message, {
    ...options,
    status: 403,
    code: options.code ?? "FORBIDDEN",
  });
}

/**
 * Return a standard HTTP 404 response.
 */
export function notFoundResponse(
  message = "The requested resource was not found.",
  options: ErrorResponseOptions = {},
): Response {
  return errorResponse(message, {
    ...options,
    status: 404,
    code: options.code ?? "NOT_FOUND",
  });
}

/**
 * Return a standard HTTP 405 response.
 */
export function methodNotAllowedResponse(
  allowedMethods: string[],
  options: ErrorResponseOptions = {},
): Response {
  if (
    !Array.isArray(allowedMethods) ||
    allowedMethods.length === 0 ||
    allowedMethods.some(
      (method) =>
        typeof method !== "string" ||
        !/^[A-Z]+$/.test(method),
    )
  ) {
    throw new Error("Invalid allowed HTTP methods.");
  }

  const headers = new Headers(options.headers);

  headers.set(
    "Allow",
    allowedMethods.join(", "),
  );

  return errorResponse(
    "This HTTP method is not supported.",
    {
      ...options,
      headers,
      status: 405,
      code: options.code ?? "METHOD_NOT_ALLOWED",
    },
  );
}

/**
 * Return a standard HTTP 409 response.
 */
export function conflictResponse(
  message = "The request conflicts with the current resource state.",
  options: ErrorResponseOptions = {},
): Response {
  return errorResponse(message, {
    ...options,
    status: 409,
    code: options.code ?? "CONFLICT",
  });
}

/**
 * Return a standard HTTP 422 response.
 */
export function unprocessableEntityResponse(
  message = "The request could not be processed.",
  options: ErrorResponseOptions = {},
): Response {
  return errorResponse(message, {
    ...options,
    status: 422,
    code: options.code ?? "UNPROCESSABLE_ENTITY",
  });
}

/**
 * Return a standard HTTP 429 response.
 */
export function tooManyRequestsResponse(
  message = "Too many requests. Please try again later.",
  retryAfterSeconds?: number,
  options: ErrorResponseOptions = {},
): Response {
  const headers = new Headers(options.headers);

  if (
    retryAfterSeconds !== undefined &&
    Number.isSafeInteger(retryAfterSeconds) &&
    retryAfterSeconds >= 0
  ) {
    headers.set(
      "Retry-After",
      String(retryAfterSeconds),
    );
  }

  return errorResponse(message, {
    ...options,
    headers,
    status: 429,
    code: options.code ?? "RATE_LIMIT_EXCEEDED",
  });
}

/**
 * Return a standard HTTP 503 response.
 */
export function serviceUnavailableResponse(
  message = "The service is temporarily unavailable.",
  options: ErrorResponseOptions = {},
): Response {
  return errorResponse(message, {
    ...options,
    status: 503,
    code: options.code ?? "SERVICE_UNAVAILABLE",
  });
}

/**
 * Return a bodyless HTTP 204 response.
 */
export function noContentResponse(
  options: ResponseOptions = {},
): Response {
  return new Response(null, {
    status: 204,
    headers: createHeaders(options),
  });
}

/**
 * Convert a known application error into a safe
 * standard HTTP response.
 *
 * Unknown server errors are deliberately hidden.
 */
export function handleApiError(
  error: unknown,
  options: ResponseOptions = {},
): Response {
  const candidate = error as {
    message?: unknown;
    status?: unknown;
    code?: unknown;
  };

  const status =
    typeof candidate?.status === "number" &&
    VALID_HTTP_STATUSES.has(candidate.status)
      ? candidate.status
      : 500;

  const code =
    typeof candidate?.code === "string"
      ? candidate.code
      : "REQUEST_FAILED";

  const message =
    typeof candidate?.message === "string"
      ? candidate.message
      : "An unexpected error occurred.";

  return errorResponse(message, {
    ...options,
    status,
    code,
    exposeMessage: status < 500,
  });
}

/**
 * Return a standard response for an unhandled error.
 *
 * Use this when the function cannot safely classify
 * the error or expose its internal details.
 */
export function internalServerErrorResponse(
  options: ResponseOptions = {},
): Response {
  return errorResponse(
    "An unexpected error occurred. Please try again later.",
    {
      ...options,
      status: 500,
      code: "INTERNAL_SERVER_ERROR",
      exposeMessage: false,
    },
  );
}

/**
 * Validate an API response status.
 *
 * Useful when constructing responses from configurable
 * application operations.
 */
export function isValidHttpStatus(
  status: number,
): boolean {
  return (
    Number.isInteger(status) &&
    status >= 200 &&
    status <= 599
  );
}
