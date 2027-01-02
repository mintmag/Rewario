
/**
 * Rewario — Shared CORS Configuration
 *
 * Responsibilities:
 * - Restrict browser access to configured frontend origins.
 * - Handle OPTIONS preflight requests.
 * - Validate requested methods and headers.
 * - Support credentialed requests only with explicit configuration.
 * - Apply consistent CORS headers to Edge Function responses.
 *
 * Security:
 * - Never uses Access-Control-Allow-Origin: *.
 * - Never trusts arbitrary Origin headers.
 * - Does not treat CORS as authentication or authorization.
 */

export interface CorsOptions {
  allowedOrigins?: string[];
  allowedMethods?: string[];
  allowedHeaders?: string[];
  exposedHeaders?: string[];
  allowCredentials?: boolean;
  maxAgeSeconds?: number;
}

const DEFAULT_ALLOWED_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
];

const DEFAULT_ALLOWED_HEADERS = [
  "authorization",
  "apikey",
  "content-type",
  "x-client-info",
  "x-request-id",
  "idempotency-key",
  "x-rewario-action",
  "x-verification-case-id",
  "x-evidence-type",
  "x-file-name",
  "x-merchant-id",
  "x-supplier-id",
  "x-procurement-order-id",
  "x-invoice-number",
  "x-invoice-date",
  "x-invoice-currency",
  "x-invoice-amount-minor",
  "x-agreement-id",
  "x-agreement-version",
  "x-template-reference",
  "x-agreement-expires-at",
  "x-signer-name",
  "x-signer-title",
  "x-signer-email",
  "x-signed-on",
  "x-signer-authority-confirmed",
];

const DEFAULT_EXPOSED_HEADERS = [
  "x-request-id",
  "retry-after",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
];

const DEFAULT_MAX_AGE_SECONDS = 600;

// Fail-closed production fallback for the live Rewario web application.
// Additional trusted origins should be supplied explicitly through
// REWARIO_ALLOWED_ORIGINS; never fall back to a wildcard origin.
const DEFAULT_ALLOWED_ORIGINS = ["https://rewario.vercel.app"];

const DENIED_PREFLIGHT_STATUS = 403;

function readEnvironmentVariable(
  name: string,
): string | undefined {
  try {
    const value = Deno.env.get(name);
    return value?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function normaliseOrigin(
  value: string,
): string | undefined {
  try {
    const url = new URL(value.trim());

    if (
      url.protocol !== "https:" &&
      url.protocol !== "http:"
    ) {
      return undefined;
    }

    if (
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return undefined;
    }

    return url.origin.toLowerCase();
  } catch {
    return undefined;
  }
}

function getEnvironmentOrigins(): string[] {
  const configured = readEnvironmentVariable(
    "REWARIO_ALLOWED_ORIGINS",
  );

  const origins: string[] = [];

  if (configured) {
    origins.push(
      ...configured
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    );
  }

  const appUrl = readEnvironmentVariable("REWARIO_APP_URL");
  const siteUrl = readEnvironmentVariable("SITE_URL");

  if (appUrl) origins.push(appUrl);
  if (siteUrl) origins.push(siteUrl);

  if (origins.length === 0) origins.push(...DEFAULT_ALLOWED_ORIGINS);
  return origins;
}

function resolveAllowedOrigins(
  options: CorsOptions,
): Set<string> {
  const configuredOrigins =
    options.allowedOrigins ?? getEnvironmentOrigins();

  const result = new Set<string>();

  for (const origin of configuredOrigins) {
    const normalised = normaliseOrigin(origin);

    if (normalised) {
      result.add(normalised);
    }
  }

  return result;
}

function resolveAllowedMethods(
  options: CorsOptions,
): Set<string> {
  const methods = options.allowedMethods ??
    DEFAULT_ALLOWED_METHODS;

  return new Set(
    methods.map((method) => method.trim().toUpperCase()),
  );
}

function resolveAllowedHeaders(
  options: CorsOptions,
): Set<string> {
  const headers = options.allowedHeaders ??
    DEFAULT_ALLOWED_HEADERS;

  return new Set(
    headers.map((header) => header.trim().toLowerCase()),
  );
}

/**
 * Checks whether an Origin is explicitly allowed.
 *
 * An absent Origin is not considered a browser origin.
 * It is therefore not rejected by this CORS check.
 */
export function isOriginAllowed(
  origin: string | null | undefined,
  options: CorsOptions = {},
): boolean {
  if (!origin) return true;

  const normalised = normaliseOrigin(origin);

  if (!normalised) return false;

  return resolveAllowedOrigins(options).has(normalised);
}

/**
 * Builds CORS headers for a request.
 *
 * Disallowed origins receive no Access-Control-Allow-Origin header.
 * Browsers will therefore block access to the response.
 */
export function getCorsHeaders(
  request: Request,
  options: CorsOptions = {},
): Headers {
  const headers = new Headers();

  headers.set("Vary", "Origin");

  const origin = request.headers.get("Origin");

  if (!origin || !isOriginAllowed(origin, options)) {
    return headers;
  }

  const normalisedOrigin = normaliseOrigin(origin);

  if (!normalisedOrigin) {
    return headers;
  }

  headers.set(
    "Access-Control-Allow-Origin",
    normalisedOrigin,
  );

  headers.set(
    "Access-Control-Allow-Methods",
    [...resolveAllowedMethods(options)].join(", "),
  );

  headers.set(
    "Access-Control-Allow-Headers",
    [...resolveAllowedHeaders(options)].join(", "),
  );

  const exposedHeaders = options.exposedHeaders ??
    DEFAULT_EXPOSED_HEADERS;

  if (exposedHeaders.length > 0) {
    headers.set(
      "Access-Control-Expose-Headers",
      exposedHeaders.join(", "),
    );
  }

  if (options.allowCredentials === true) {
    headers.set(
      "Access-Control-Allow-Credentials",
      "true",
    );
  }

  const maxAge = options.maxAgeSeconds ??
    DEFAULT_MAX_AGE_SECONDS;

  if (
    Number.isInteger(maxAge) &&
    maxAge >= 0 &&
    maxAge <= 86400
  ) {
    headers.set(
      "Access-Control-Max-Age",
      String(maxAge),
    );
  }

  return headers;
}

/**
 * Adds CORS headers to an existing response.
 *
 * Existing response headers are preserved.
 */
export function withCorsHeaders(
  response: Response,
  request: Request,
  options: CorsOptions = {},
): Response {
  const headers = new Headers(response.headers);
  const corsHeaders = getCorsHeaders(request, options);

  corsHeaders.forEach((value, key) => {
    if (key.toLowerCase() === "vary") {
      const existing = headers.get("Vary");

      if (existing) {
        const values = new Set(
          existing.split(",").map((item) => item.trim()),
        );

        values.add("Origin");
        headers.set("Vary", [...values].join(", "));
      } else {
        headers.set("Vary", "Origin");
      }

      return;
    }

    headers.set(key, value);
  });

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Handles OPTIONS preflight requests.
 *
 * Returns:
 * - A 204 response when the preflight request is accepted.
 * - A 403 response when the origin, method or requested headers
 *   are not allowed.
 * - null when the request is not an OPTIONS request.
 */
export function handleCorsPreflightRequest(
  request: Request,
  options: CorsOptions = {},
): Response | null {
  if (request.method.toUpperCase() !== "OPTIONS") {
    return null;
  }

  const origin = request.headers.get("Origin");

  if (origin && !isOriginAllowed(origin, options)) {
    return new Response(
      JSON.stringify({
        success: false,
        error: {
          code: "CORS_ORIGIN_DENIED",
          message: "This origin is not permitted.",
        },
      }),
      {
        status: DENIED_PREFLIGHT_STATUS,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Vary": "Origin",
        },
      },
    );
  }

  const requestedMethod = request.headers
    .get("Access-Control-Request-Method");

  if (requestedMethod) {
    const allowedMethods = resolveAllowedMethods(options);

    if (!allowedMethods.has(requestedMethod.toUpperCase())) {
      return new Response(
        JSON.stringify({
          success: false,
          error: {
            code: "CORS_METHOD_DENIED",
            message: "This request method is not permitted.",
          },
        }),
        {
          status: DENIED_PREFLIGHT_STATUS,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Vary": "Origin",
          },
        },
      );
    }
  }

  const requestedHeaders = request.headers
    .get("Access-Control-Request-Headers");

  if (requestedHeaders) {
    const allowedHeaders = resolveAllowedHeaders(options);

    const requested = requestedHeaders
      .split(",")
      .map((header) => header.trim().toLowerCase())
      .filter(Boolean);

    const hasDisallowedHeader = requested.some(
      (header) => !allowedHeaders.has(header),
    );

    if (hasDisallowedHeader) {
      return new Response(
        JSON.stringify({
          success: false,
          error: {
            code: "CORS_HEADER_DENIED",
            message: "One or more request headers are not permitted.",
          },
        }),
        {
          status: DENIED_PREFLIGHT_STATUS,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Vary": "Origin",
          },
        },
      );
    }
  }

  return new Response(null, {
    status: 204,
    headers: {
      ...Object.fromEntries(
        getCorsHeaders(request, options).entries(),
      ),
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Recommended default CORS configuration for Rewario Edge Functions.
 *
 * Origins must be configured using:
 * REWARIO_ALLOWED_ORIGINS
 *
 * Example:
 * https://rewario.com,https://www.rewario.com
 *
 * Do not include paths or trailing application routes.
 */
export const REWARIO_CORS_OPTIONS: Readonly<CorsOptions> = {
  allowedMethods: DEFAULT_ALLOWED_METHODS,
  allowedHeaders: DEFAULT_ALLOWED_HEADERS,
  exposedHeaders: DEFAULT_EXPOSED_HEADERS,
  allowCredentials: false,
  maxAgeSeconds: DEFAULT_MAX_AGE_SECONDS,
};
