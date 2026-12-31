
/**
 * Rewario — Shared Security Infrastructure
 *
 * File:
 * supabase/functions/_shared/security.ts
 *
 * Responsibilities:
 * - Generate cryptographically secure random values.
 * - Hash sensitive values using SHA-256.
 * - Compare secrets without ordinary early-exit comparison.
 * - Validate security-sensitive input.
 * - Sanitize sensitive values before logging.
 * - Provide secure request-header helpers.
 *
 * This module does not replace authentication, authorization,
 * database constraints, rate limiting or provider verification.
 */

export class SecurityError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(
    message: string,
    code = "SECURITY_ERROR",
    status = 400,
  ) {
    super(message);
    this.name = "SecurityError";
    this.code = code;
    this.status = status;
  }
}

const HEX_PATTERN = /^[a-fA-F0-9]+$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SENSITIVE_KEY_PATTERN =
  /(password|secret|token|authorization|api.?key|private.?key|pin|otp|cvv|card.?number|credential)/i;

/**
 * Ensures the runtime provides cryptographically secure randomness.
 */
function getSecureCrypto(): Crypto {
  if (
    typeof globalThis.crypto === "undefined" ||
    typeof globalThis.crypto.getRandomValues !== "function" ||
    typeof globalThis.crypto.subtle === "undefined"
  ) {
    throw new SecurityError(
      "Cryptographic security functions are unavailable.",
      "CRYPTO_UNAVAILABLE",
      503,
    );
  }

  return globalThis.crypto;
}

/**
 * Generates cryptographically secure random bytes.
 */
export function generateSecureRandomBytes(
  length: number,
): Uint8Array {
  if (
    !Number.isInteger(length) ||
    length < 1 ||
    length > 65536
  ) {
    throw new SecurityError(
      "Random byte length must be between 1 and 65536.",
      "INVALID_RANDOM_LENGTH",
    );
  }

  const crypto = getSecureCrypto();
  const bytes = new Uint8Array(length);

  crypto.getRandomValues(bytes);

  return bytes;
}

/**
 * Converts bytes to lowercase hexadecimal.
 */
export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Converts hexadecimal into bytes.
 */
export function hexToBytes(hex: string): Uint8Array {
  if (
    typeof hex !== "string" ||
    hex.length === 0 ||
    hex.length % 2 !== 0 ||
    !HEX_PATTERN.test(hex)
  ) {
    throw new SecurityError(
      "Invalid hexadecimal value.",
      "INVALID_HEX_VALUE",
    );
  }

  const bytes = new Uint8Array(hex.length / 2);

  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(
      hex.slice(index * 2, index * 2 + 2),
      16,
    );
  }

  return bytes;
}

/**
 * Generates a cryptographically secure hexadecimal token.
 */
export function generateSecureToken(
  byteLength = 32,
): string {
  return bytesToHex(generateSecureRandomBytes(byteLength));
}

/**
 * Generates a URL-safe random token.
 */
export function generateSecureUrlToken(
  byteLength = 32,
): string {
  const bytes = generateSecureRandomBytes(byteLength);

  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Generates a numeric code.
 *
 * This uses rejection sampling to avoid modulo bias.
 * Numeric PINs still require strong rate limiting and expiry.
 */
export function generateSecureNumericCode(
  length: number,
): string {
  if (
    !Number.isInteger(length) ||
    length < 4 ||
    length > 12
  ) {
    throw new SecurityError(
      "Numeric code length must be between 4 and 12.",
      "INVALID_NUMERIC_CODE_LENGTH",
    );
  }

  const digits: number[] = [];

  while (digits.length < length) {
    const bytes = generateSecureRandomBytes(
      Math.max(16, length - digits.length),
    );

    for (const byte of bytes) {
      if (byte >= 250) continue;

      digits.push(byte % 10);

      if (digits.length === length) break;
    }
  }

  return digits.join("");
}

/**
 * Generates a UUID using the cryptographic runtime.
 */
export function generateSecureUuid(): string {
  const crypto = getSecureCrypto();

  if (typeof crypto.randomUUID !== "function") {
    throw new SecurityError(
      "Secure UUID generation is unavailable.",
      "UUID_GENERATION_UNAVAILABLE",
      503,
    );
  }

  return crypto.randomUUID();
}

/**
 * Calculates a SHA-256 digest and returns hexadecimal output.
 */
export async function sha256Hex(
  value: string | Uint8Array,
): Promise<string> {
  if (
    typeof value !== "string" &&
    !(value instanceof Uint8Array)
  ) {
    throw new SecurityError(
      "Unsupported SHA-256 input.",
      "INVALID_HASH_INPUT",
    );
  }

  // Copy into a fresh ArrayBuffer-backed view. This avoids
  // passing a potentially SharedArrayBuffer-backed view to Web Crypto.
  const input = new Uint8Array(
    typeof value === "string"
      ? new TextEncoder().encode(value)
      : value,
  ).buffer;

  const digest = await getSecureCrypto()
    .subtle
    .digest("SHA-256", input);

  return bytesToHex(new Uint8Array(digest));
}

/**
 * Compares two byte arrays without stopping at the first
 * differing byte.
 *
 * Note: JavaScript does not provide a formal constant-time
 * execution guarantee. For high-value secret verification,
 * use a dedicated server-side verification design.
 */
export function constantTimeEqualBytes(
  first: Uint8Array,
  second: Uint8Array,
): boolean {
  const maximumLength = Math.max(first.length, second.length);

  let difference = first.length ^ second.length;

  for (let index = 0; index < maximumLength; index++) {
    const firstByte = first[index] ?? 0;
    const secondByte = second[index] ?? 0;

    difference |= firstByte ^ secondByte;
  }

  return difference === 0;
}

/**
 * Compares two hexadecimal digests.
 */
export function constantTimeEqualHex(
  first: string,
  second: string,
): boolean {
  if (
    typeof first !== "string" ||
    typeof second !== "string" ||
    !HEX_PATTERN.test(first) ||
    !HEX_PATTERN.test(second) ||
    first.length % 2 !== 0 ||
    second.length % 2 !== 0
  ) {
    return false;
  }

  return constantTimeEqualBytes(
    hexToBytes(first),
    hexToBytes(second),
  );
}

/**
 * Compares two UTF-8 strings.
 *
 * Do not treat this helper as a substitute for a proper
 * password hashing or secret-verification system.
 */
export function constantTimeEqualStrings(
  first: string,
  second: string,
): boolean {
  if (
    typeof first !== "string" ||
    typeof second !== "string"
  ) {
    return false;
  }

  return constantTimeEqualBytes(
    new TextEncoder().encode(first),
    new TextEncoder().encode(second),
  );
}

/**
 * Validates UUID format.
 */
export function isValidUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * Validates a secret's minimum and maximum length.
 */
export function validateSecretLength(
  secret: string,
  minimumLength = 16,
  maximumLength = 4096,
): boolean {
  return typeof secret === "string" &&
    secret.length >= minimumLength &&
    secret.length <= maximumLength;
}

/**
 * Validates an HTTP request method.
 */
export function isAllowedRequestMethod(
  method: string,
  allowedMethods: readonly string[] = [
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
  ],
): boolean {
  return allowedMethods.includes(method.toUpperCase());
}

/**
 * Validates a request content type.
 */
export function isJsonContentType(
  contentType: string | null,
): boolean {
  if (!contentType) return false;

  return contentType
    .split(";")[0]
    .trim()
    .toLowerCase() === "application/json";
}

/**
 * Reads a request identifier.
 *
 * The value is validated before it is returned.
 */
export function getSafeRequestId(
  request: Request,
): string | null {
  const value = request.headers.get("x-request-id");

  if (!value) return null;

  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(value)) {
    return null;
  }

  return value;
}

/**
 * Removes sensitive values from an object before logging.
 *
 * Nested objects are sanitized recursively.
 */
export function redactSensitiveObject(
  input: unknown,
  depth = 0,
): unknown {
  if (depth > 8) return "[MAX_DEPTH]";

  if (Array.isArray(input)) {
    return input.slice(0, 100).map((value) =>
      redactSensitiveObject(value, depth + 1)
    );
  }

  if (
    input === null ||
    typeof input !== "object"
  ) {
    if (typeof input === "string" && input.length > 2000) {
      return `${input.slice(0, 2000)}[TRUNCATED]`;
    }

    return input;
  }

  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = "[REDACTED]";
      continue;
    }

    result[key] = redactSensitiveObject(
      value,
      depth + 1,
    );
  }

  return result;
}

/**
 * Removes sensitive query parameters from a URL.
 */
export function sanitizeUrlForLogging(
  rawUrl: string,
): string {
  try {
    const url = new URL(rawUrl);

    const sensitiveParameters = [
      "token",
      "access_token",
      "refresh_token",
      "secret",
      "pin",
      "otp",
      "password",
      "key",
      "authorization",
    ];

    for (const parameter of sensitiveParameters) {
      if (url.searchParams.has(parameter)) {
        url.searchParams.set(parameter, "[REDACTED]");
      }
    }

    return url.toString();
  } catch {
    return "[INVALID_URL]";
  }
}

/**
 * Validates a webhook timestamp against a permitted age.
 *
 * The caller must separately verify the webhook signature.
 */
export function isWebhookTimestampFresh(
  timestampSeconds: number,
  maximumAgeSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (
    !Number.isSafeInteger(timestampSeconds) ||
    !Number.isSafeInteger(maximumAgeSeconds) ||
    maximumAgeSeconds <= 0
  ) {
    return false;
  }

  const age = nowSeconds - timestampSeconds;

  return age >= 0 && age <= maximumAgeSeconds;
}

/**
 * Validates a secret-bearing webhook signature format.
 *
 * This only checks format. It does not verify authenticity.
 */
export function isValidWebhookSignatureFormat(
  signature: string,
  expectedLength = 64,
): boolean {
  return typeof signature === "string" &&
    signature.length === expectedLength &&
    HEX_PATTERN.test(signature);
}

/**
 * Identifies security errors.
 */
export function isSecurityError(
  error: unknown,
): error is SecurityError {
  return error instanceof SecurityError;
}
