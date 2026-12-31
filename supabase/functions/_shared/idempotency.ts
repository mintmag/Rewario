
/**
 * REWARIO
 * Shared Edge Function Idempotency
 *
 * Responsibilities:
 * - Prevent duplicate processing of operations.
 * - Detect conflicting reuse of idempotency keys.
 * - Fingerprint request payloads.
 * - Claim operations atomically.
 * - Store successful responses for safe replay.
 * - Recover abandoned operations after expiration.
 *
 * SECURITY:
 * Production storage must be shared and persistent.
 * Operation claims must be atomic across all instances.
 *
 * Never rely on an in-memory Map for production.
 */

export type IdempotencyStatus =
  | "processing"
  | "completed"
  | "failed";

export interface IdempotencyRecord {
  keyHash: string;
  operation: string;
  userId: string;
  requestHash: string;
  status: IdempotencyStatus;
  responseStatus: number | null;
  responseBody: unknown | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  claimToken: string;
  leaseExpiresAt: number;
}

export interface IdempotencyClaim {
  acquired: boolean;
  record: IdempotencyRecord;
}

export interface IdempotencyStore {
  /**
   * Atomically claim a new operation.
   *
   * Requirements:
   * - Only one concurrent request may acquire a new key.
   * - An existing key must return its existing record.
   * - Expired processing records may be reclaimed safely.
   * - A completed record must never be silently reclaimed.
   */
  claim(
    record: IdempotencyRecord,
  ): Promise<IdempotencyClaim>;

  /**
   * Mark a claimed operation as completed.
   *
   * Must verify that the caller still owns the claim.
   */
  complete(
    keyHash: string,
    requestHash: string,
    responseStatus: number,
    responseBody: unknown,
    claimToken: string,
  ): Promise<void>;

  /**
   * Mark an operation as failed.
   *
   * Must verify that the caller still owns the claim.
   */
  fail(
    keyHash: string,
    requestHash: string,
    claimToken: string,
  ): Promise<void>;
}

export interface IdempotencyOptions {
  key: string;
  operation: string;
  userId: string;
  requestBody: unknown;
  store: IdempotencyStore;
  ttlSeconds?: number;
  now?: number;
}

export interface IdempotencyExecution<T> {
  status: "execute";
  keyHash: string;
  requestHash: string;
  record: IdempotencyRecord;
}

export interface IdempotencyReplay<T> {
  status: "replay";
  responseStatus: number;
  responseBody: T;
}

export type IdempotencyDecision<T> =
  | IdempotencyExecution<T>
  | IdempotencyReplay<T>;

export class IdempotencyError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(
    message: string,
    code: string,
    status = 409,
  ) {
    super(message);
    this.name = "IdempotencyError";
    this.code = code;
    this.status = status;
  }
}

export class IdempotencyStoreError extends Error {
  readonly status = 503;
  readonly code = "IDEMPOTENCY_STORE_UNAVAILABLE";

  constructor(
    message = "Idempotency storage is temporarily unavailable.",
  ) {
    super(message);
    this.name = "IdempotencyStoreError";
  }
}

const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const MAX_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_KEY_LENGTH = 200;
const MAX_OPERATION_LENGTH = 120;
const MAX_USER_ID_LENGTH = 200;
const PROCESSING_LEASE_SECONDS = 300;

function validateText(
  value: string,
  field: string,
  maximumLength: number,
): void {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maximumLength
  ) {
    throw new IdempotencyError(
      `Invalid ${field}.`,
      "INVALID_IDEMPOTENCY_INPUT",
      400,
    );
  }
}

function validateOptions(
  options: IdempotencyOptions,
): void {
  validateText(
    options.key,
    "idempotency key",
    MAX_KEY_LENGTH,
  );

  validateText(
    options.operation,
    "operation",
    MAX_OPERATION_LENGTH,
  );

  validateText(
    options.userId,
    "user ID",
    MAX_USER_ID_LENGTH,
  );

  if (!options.store) {
    throw new IdempotencyStoreError(
      "An idempotency storage adapter is required.",
    );
  }

  const ttl = options.ttlSeconds ??
    DEFAULT_TTL_SECONDS;

  if (
    !Number.isSafeInteger(ttl) ||
    ttl < 1 ||
    ttl > MAX_TTL_SECONDS
  ) {
    throw new IdempotencyError(
      "Invalid idempotency expiration period.",
      "INVALID_IDEMPOTENCY_TTL",
      400,
    );
  }
}

/**
 * Convert supported request data into deterministic JSON.
 *
 * Object keys are sorted recursively so equivalent
 * JSON objects produce identical fingerprints.
 */
function canonicalize(value: unknown): string {
  if (value === null) {
    return "null";
  }

  if (
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new IdempotencyError(
        "Request contains an invalid number.",
        "INVALID_REQUEST_PAYLOAD",
        400,
      );
    }

    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }

  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      throw new IdempotencyError(
        "Request contains an unsupported data type.",
        "INVALID_REQUEST_PAYLOAD",
        400,
      );
    }

    const record = value as Record<string, unknown>;

    const entries = Object.keys(record)
      .sort()
      .map((key) => {
        const item = record[key];

        if (
          item === undefined ||
          typeof item === "function" ||
          typeof item === "symbol" ||
          typeof item === "bigint"
        ) {
          throw new IdempotencyError(
            "Request contains unsupported data.",
            "INVALID_REQUEST_PAYLOAD",
            400,
          );
        }

        return `${JSON.stringify(key)}:${canonicalize(item)}`;
      });

    return `{${entries.join(",")}}`;
  }

  throw new IdempotencyError(
    "Request contains an unsupported data type.",
    "INVALID_REQUEST_PAYLOAD",
    400,
  );
}

/**
 * Create a SHA-256 hash.
 */
async function sha256(value: string): Promise<string> {
  try {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(value),
    );

    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    throw new IdempotencyStoreError(
      "Unable to generate a secure operation fingerprint.",
    );
  }
}

/**
 * Generate an operation-specific, user-specific key hash.
 *
 * Raw idempotency keys are never stored by this module.
 */
async function createKeyHash(
  operation: string,
  userId: string,
  key: string,
): Promise<string> {
  return await sha256(
    `rewario:idempotency:v1:${operation}:${userId}:${key}`,
  );
}

/**
 * Generate a deterministic request fingerprint.
 */
export async function createRequestFingerprint(
  operation: string,
  userId: string,
  requestBody: unknown,
): Promise<string> {
  validateText(
    operation,
    "operation",
    MAX_OPERATION_LENGTH,
  );

  validateText(
    userId,
    "user ID",
    MAX_USER_ID_LENGTH,
  );

  const canonicalBody = canonicalize(requestBody);

  return await sha256(
    `rewario:request:v1:${operation}:${userId}:${canonicalBody}`,
  );
}

/**
 * Claim an idempotent operation or return its previous result.
 */
export async function beginIdempotentOperation<T = unknown>(
  options: IdempotencyOptions,
): Promise<IdempotencyDecision<T>> {
  validateOptions(options);

  const {
    key,
    operation,
    userId,
    requestBody,
    store,
    now = Date.now(),
  } = options;

  if (!Number.isFinite(now) || now < 0) {
    throw new IdempotencyError(
      "Invalid operation timestamp.",
      "INVALID_OPERATION_TIME",
      400,
    );
  }

  const ttlSeconds = options.ttlSeconds ??
    DEFAULT_TTL_SECONDS;

  const keyHash = await createKeyHash(
    operation,
    userId,
    key,
  );

  const requestHash = await createRequestFingerprint(
    operation,
    userId,
    requestBody,
  );

  const newRecord: IdempotencyRecord = {
    keyHash,
    operation,
    userId,
    requestHash,
    status: "processing",
    responseStatus: null,
    responseBody: null,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + ttlSeconds * 1000,
    claimToken: crypto.randomUUID(),
    leaseExpiresAt: now + PROCESSING_LEASE_SECONDS * 1000,
  };

  let claim: IdempotencyClaim;

  try {
    claim = await store.claim(newRecord);
  } catch {
    throw new IdempotencyStoreError();
  }

  if (
    !claim ||
    typeof claim.acquired !== "boolean" ||
    !claim.record
  ) {
    throw new IdempotencyStoreError(
      "The idempotency store returned an invalid claim.",
    );
  }

  const existing = claim.record;

  if (
    existing.keyHash !== keyHash ||
    existing.operation !== operation ||
    existing.userId !== userId
  ) {
    throw new IdempotencyStoreError(
      "The idempotency store returned a mismatched record.",
    );
  }

  if (existing.requestHash !== requestHash) {
    throw new IdempotencyError(
      "This idempotency key has already been used with different request data.",
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
    );
  }

  if (claim.acquired) {
    if (existing.status !== "processing") {
      throw new IdempotencyStoreError(
        "The storage adapter returned an invalid operation claim.",
      );
    }

    return {
      status: "execute",
      keyHash,
      requestHash,
      record: existing,
    };
  }

  if (existing.status === "completed") {
    if (
      !Number.isInteger(existing.responseStatus) ||
      existing.responseStatus === null ||
      existing.responseBody === null
    ) {
      throw new IdempotencyStoreError(
        "The stored operation response is incomplete.",
      );
    }

    return {
      status: "replay",
      responseStatus: existing.responseStatus,
      responseBody: existing.responseBody as T,
    };
  }

  if (existing.status === "processing") {
    throw new IdempotencyError(
      "This operation is already being processed. Please retry shortly.",
      "IDEMPOTENCY_OPERATION_IN_PROGRESS",
      409,
    );
  }

  if (existing.status === "failed") {
    throw new IdempotencyError(
      "This operation previously failed. Use a new idempotency key to start a new operation.",
      "IDEMPOTENCY_OPERATION_FAILED",
      409,
    );
  }

  throw new IdempotencyStoreError(
    "The stored operation has an unknown status.",
  );
}

/**
 * Save the successful result of a claimed operation.
 *
 * Only store responses that are safe to replay.
 * Do not include access tokens, PINs, secrets,
 * payment credentials or private authentication data.
 */
export async function completeIdempotentOperation(
  execution: IdempotencyExecution<unknown>,
  store: IdempotencyStore,
  responseStatus: number,
  responseBody: unknown,
  now = Date.now(),
): Promise<void> {
  if (
    !execution ||
    execution.status !== "execute" ||
    !store ||
    typeof store.complete !== "function"
  ) {
    throw new IdempotencyStoreError(
      "Invalid idempotency completion request.",
    );
  }

  if (
    !Number.isInteger(responseStatus) ||
    responseStatus < 200 ||
    responseStatus > 299
  ) {
    throw new IdempotencyError(
      "Only successful HTTP responses can be stored as completed operations.",
      "INVALID_IDEMPOTENCY_RESPONSE",
      400,
    );
  }

  if (!Number.isFinite(now) || now < 0) {
    throw new IdempotencyError(
      "Invalid completion timestamp.",
      "INVALID_OPERATION_TIME",
      400,
    );
  }

  try {
    await store.complete(
      execution.keyHash,
      execution.requestHash,
      responseStatus,
      responseBody,
      execution.record.claimToken,
    );
  } catch {
    throw new IdempotencyStoreError(
      "Unable to persist the completed operation.",
    );
  }
}

/**
 * Mark a claimed operation as failed.
 *
 * The production adapter must verify the request
 * fingerprint and current claim ownership.
 */
export async function failIdempotentOperation(
  execution: IdempotencyExecution<unknown>,
  store: IdempotencyStore,
  now = Date.now(),
): Promise<void> {
  if (
    !execution ||
    execution.status !== "execute" ||
    !store ||
    typeof store.fail !== "function"
  ) {
    throw new IdempotencyStoreError(
      "Invalid idempotency failure request.",
    );
  }

  if (!Number.isFinite(now) || now < 0) {
    throw new IdempotencyError(
      "Invalid failure timestamp.",
      "INVALID_OPERATION_TIME",
      400,
    );
  }

  try {
    await store.fail(
      execution.keyHash,
      execution.requestHash,
      execution.record.claimToken,
    );
  } catch {
    throw new IdempotencyStoreError(
      "Unable to update the failed operation.",
    );
  }
}

/**
 * Identify idempotency errors.
 */
export function isIdempotencyError(
  error: unknown,
): error is IdempotencyError {
  return error instanceof IdempotencyError;
}

/**
 * Identify idempotency storage errors.
 */
export function isIdempotencyStoreError(
  error: unknown,
): error is IdempotencyStoreError {
  return error instanceof IdempotencyStoreError;
}
