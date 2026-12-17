
/**
 * REWARIO
 * Shared Edge Function Rate Limiting
 *
 * Responsibilities:
 * - Define rate-limit policies.
 * - Generate secure, hashed rate-limit keys.
 * - Enforce atomic shared rate limits.
 * - Support authenticated users and guest identifiers.
 * - Produce standard HTTP rate-limit headers.
 *
 * SECURITY:
 * Production storage MUST be shared across Edge Function
 * instances and MUST perform atomic counter updates.
 *
 * An in-memory counter is NOT a production implementation.
 */

export interface RateLimitPolicy {
  /** Unique operation name, e.g. "gift-reveal". */
  name: string;

  /** Maximum permitted requests within the window. */
  limit: number;

  /** Window duration in seconds. */
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;

  /** Unix timestamp in milliseconds. */
  resetAt: number;

  /** Seconds until the client may retry. */
  retryAfterSeconds: number;
}

export interface RateLimitStore {
  /**
   * Atomically consume one request from a rate-limit bucket.
   *
   * The implementation must:
   * 1. Create or update the bucket atomically.
   * 2. Enforce the limit across concurrent requests.
   * 3. Reset expired windows correctly.
   * 4. Return the resulting request count and reset time.
   *
   * This must use shared persistent storage in production.
   */
  consume(
    key: string,
    limit: number,
    windowSeconds: number,
    nowMs: number,
  ): Promise<RateLimitResult>;
}

export interface RateLimitOptions {
  policy: RateLimitPolicy;
  identifier: string;
  store: RateLimitStore;
  now?: number;
}

export class RateLimitError extends Error {
  readonly status = 429;
  readonly code = "RATE_LIMIT_EXCEEDED";

  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: number;
  readonly retryAfterSeconds: number;

  constructor(result: RateLimitResult) {
    super("Too many requests. Please try again later.");

    this.name = "RateLimitError";

    this.limit = result.limit;
    this.remaining = result.remaining;
    this.resetAt = result.resetAt;
    this.retryAfterSeconds = Math.max(
      1,
      result.retryAfterSeconds,
    );
  }
}

export class RateLimitStoreError extends Error {
  readonly status = 503;
  readonly code = "RATE_LIMIT_STORE_UNAVAILABLE";

  constructor(
    message = "Rate limiting is temporarily unavailable.",
  ) {
    super(message);
    this.name = "RateLimitStoreError";
  }
}

function validatePolicy(
  policy: RateLimitPolicy,
): void {
  if (
    !policy ||
    typeof policy.name !== "string" ||
    policy.name.trim().length === 0
  ) {
    throw new Error("A valid rate-limit policy name is required.");
  }

  if (
    !Number.isSafeInteger(policy.limit) ||
    policy.limit < 1
  ) {
    throw new Error(
      "Rate-limit maximum must be a positive integer.",
    );
  }

  if (
    !Number.isSafeInteger(policy.windowSeconds) ||
    policy.windowSeconds < 1
  ) {
    throw new Error(
      "Rate-limit window must be a positive integer.",
    );
  }
}

function validateIdentifier(
  identifier: string,
): void {
  if (
    typeof identifier !== "string" ||
    identifier.trim().length === 0
  ) {
    throw new Error(
      "A valid rate-limit identifier is required.",
    );
  }

  if (identifier.length > 2048) {
    throw new Error(
      "Rate-limit identifier is too long.",
    );
  }
}

/**
 * Create a one-way SHA-256 hash of a rate-limit key.
 *
 * Raw user identifiers and IP addresses are not
 * included in the persistent bucket key.
 */
export async function hashRateLimitKey(
  namespace: string,
  identifier: string,
): Promise<string> {
  if (
    typeof namespace !== "string" ||
    namespace.trim().length === 0
  ) {
    throw new Error(
      "A valid rate-limit namespace is required.",
    );
  }

  validateIdentifier(identifier);

  const input = `${namespace.trim()}:${identifier.trim()}`;

  try {
    const encoded = new TextEncoder().encode(input);

    const digest = await crypto.subtle.digest(
      "SHA-256",
      encoded,
    );

    const bytes = new Uint8Array(digest);

    const hash = Array.from(bytes)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");

    return `${namespace.trim()}:${hash}`;
  } catch {
    throw new RateLimitStoreError(
      "Unable to generate a secure rate-limit identifier.",
    );
  }
}

/**
 * Check and consume a rate-limit request.
 *
 * The supplied store must provide atomic shared
 * storage. Do not substitute a local Map or variable.
 */
export async function checkRateLimit(
  options: RateLimitOptions,
): Promise<RateLimitResult> {
  const {
    policy,
    identifier,
    store,
    now = Date.now(),
  } = options;

  validatePolicy(policy);
  validateIdentifier(identifier);

  if (!store || typeof store.consume !== "function") {
    throw new RateLimitStoreError(
      "A valid shared rate-limit store is required.",
    );
  }

  if (!Number.isFinite(now) || now < 0) {
    throw new Error("Invalid rate-limit clock value.");
  }

  const key = await hashRateLimitKey(
    policy.name,
    identifier,
  );

  let result: RateLimitResult;

  try {
    result = await store.consume(
      key,
      policy.limit,
      policy.windowSeconds,
      now,
    );
  } catch {
    throw new RateLimitStoreError();
  }

  if (
    !result ||
    typeof result.allowed !== "boolean" ||
    !Number.isSafeInteger(result.limit) ||
    !Number.isSafeInteger(result.remaining) ||
    !Number.isFinite(result.resetAt) ||
    !Number.isFinite(result.retryAfterSeconds)
  ) {
    throw new RateLimitStoreError(
      "The rate-limit store returned an invalid result.",
    );
  }

  if (
    result.limit !== policy.limit ||
    result.remaining < 0 ||
    result.remaining > result.limit ||
    result.resetAt < 0 ||
    result.retryAfterSeconds < 0
  ) {
    throw new RateLimitStoreError(
      "The rate-limit store returned inconsistent values.",
    );
  }

  return result;
}

/**
 * Enforce a rate limit.
 *
 * Throws RateLimitError when the request is denied.
 */
export async function requireRateLimit(
  options: RateLimitOptions,
): Promise<RateLimitResult> {
  const result = await checkRateLimit(options);

  if (!result.allowed) {
    throw new RateLimitError(result);
  }

  return result;
}

/**
 * Generate standard HTTP rate-limit headers.
 */
export function getRateLimitHeaders(
  result: RateLimitResult,
): Record<string, string> {
  const resetSeconds = Math.max(
    0,
    Math.ceil(
      (result.resetAt - Date.now()) / 1000,
    ),
  );

  return {
    "RateLimit-Limit": String(result.limit),
    "RateLimit-Remaining": String(result.remaining),
    "RateLimit-Reset": String(resetSeconds),
  };
}

/**
 * Generate headers for a rejected request.
 */
export function getRateLimitErrorHeaders(
  error: RateLimitError,
): Record<string, string> {
  return {
    ...getRateLimitHeaders({
      allowed: false,
      limit: error.limit,
      remaining: error.remaining,
      resetAt: error.resetAt,
      retryAfterSeconds: error.retryAfterSeconds,
    }),

    "Retry-After": String(
      error.retryAfterSeconds,
    ),
  };
}

/**
 * Obtain a network identifier for guest requests.
 *
 * IMPORTANT:
 * Only trust proxy headers when the request reaches
 * the Edge Function through a known, trusted proxy.
 *
 * For authenticated requests, prefer the verified
 * Supabase user ID instead of an IP address.
 */
export function getRequestIpIdentifier(
  request: Request,
): string {
  const cloudflareIp = request.headers.get(
    "cf-connecting-ip",
  );

  if (cloudflareIp?.trim()) {
    return `ip:${cloudflareIp.trim()}`;
  }

  const realIp = request.headers.get("x-real-ip");

  if (realIp?.trim()) {
    return `ip:${realIp.trim()}`;
  }

  const forwardedFor = request.headers.get(
    "x-forwarded-for",
  );

  if (forwardedFor?.trim()) {
    const firstIp = forwardedFor
      .split(",")[0]
      .trim();

    if (firstIp) {
      return `ip:${firstIp}`;
    }
  }

  throw new RateLimitStoreError(
    "A trusted client network identifier is unavailable.",
  );
}

/**
 * Build an authenticated-user identifier.
 *
 * The user ID must come from verified authentication,
 * never from an untrusted request body.
 */
export function getUserRateLimitIdentifier(
  authenticatedUserId: string,
): string {
  validateIdentifier(authenticatedUserId);

  return `user:${authenticatedUserId.trim()}`;
}

/**
 * Identify rate-limit errors.
 */
export function isRateLimitError(
  error: unknown,
): error is RateLimitError {
  return error instanceof RateLimitError;
}

/**
 * Identify rate-limit storage failures.
 */
export function isRateLimitStoreError(
  error: unknown,
): error is RateLimitStoreError {
  return error instanceof RateLimitStoreError;
}

/**
 * Example policy definitions.
 *
 * These are starting defaults, not final commercial
 * limits. They will be reviewed against actual traffic,
 * security requirements and service costs.
 */
export const RATE_LIMIT_POLICIES = {
  generalApi: {
    name: "general-api",
    limit: 60,
    windowSeconds: 60,
  },

  authentication: {
    name: "authentication",
    limit: 10,
    windowSeconds: 300,
  },

  giftReveal: {
    name: "gift-reveal",
    limit: 5,
    windowSeconds: 300,
  },

  giftRedemption: {
    name: "gift-redemption",
    limit: 10,
    windowSeconds: 300,
  },

  paymentCreation: {
    name: "payment-creation",
    limit: 10,
    windowSeconds: 300,
  },

  aiMessageGeneration: {
    name: "ai-message-generation",
    limit: 10,
    windowSeconds: 300,
  },

  mediaUpload: {
    name: "media-upload",
    limit: 10,
    windowSeconds: 300,
  },

  voiceCallRequest: {
    name: "voice-call-request",
    limit: 3,
    windowSeconds: 3600,
  },
} satisfies Record<string, RateLimitPolicy>;
