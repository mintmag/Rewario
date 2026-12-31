
/**
 * Rewario — Shared Edge Function Error Handling
 *
 * Responsibilities:
 * - Define consistent application errors.
 * - Classify known operational errors.
 * - Convert unknown errors into safe public error details.
 * - Prevent internal implementation details from reaching clients.
 *
 * This module does not create HTTP responses.
 * Use response.ts for HTTP response construction.
 */

export type RewarioErrorCode =
  | "VALIDATION_ERROR"
  | "AUTHENTICATION_REQUIRED"
  | "INVALID_AUTHENTICATION"
  | "PERMISSION_DENIED"
  | "RESOURCE_NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "CONFLICT"
  | "RATE_LIMIT_EXCEEDED"
  | "IDEMPOTENCY_CONFLICT"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "BUSINESS_RULE_VIOLATION"
  | "PAYMENT_FAILED"
  | "INSUFFICIENT_BALANCE"
  | "INVALID_MONEY"
  | "SERVICE_UNAVAILABLE"
  | "DEPENDENCY_FAILURE"
  | "INTERNAL_ERROR";

export type ErrorClassification =
  | "validation"
  | "authentication"
  | "authorization"
  | "not_found"
  | "conflict"
  | "rate_limit"
  | "business_rule"
  | "payment"
  | "dependency"
  | "internal";

export interface PublicErrorDetail {
  code: RewarioErrorCode;
  message: string;
  status: number;
  classification: ErrorClassification;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export interface RewarioErrorOptions {
  code: RewarioErrorCode;
  message: string;
  status?: number;
  classification: ErrorClassification;
  retryable?: boolean;
  details?: Record<string, unknown>;
  cause?: unknown;
  exposeDetails?: boolean;
}

export interface ErrorNormalizationOptions {
  requestId?: string;
  includeSafeDetails?: boolean;
}

export interface ErrorDescriptor {
  code: RewarioErrorCode;
  status: number;
  classification: ErrorClassification;
  retryable: boolean;
  defaultMessage: string;
  exposeMessage: boolean;
}

const ERROR_DEFINITIONS: Record<
  RewarioErrorCode,
  ErrorDescriptor
> = {
  VALIDATION_ERROR: {
    code: "VALIDATION_ERROR",
    status: 400,
    classification: "validation",
    retryable: false,
    defaultMessage: "The submitted information is invalid.",
    exposeMessage: true,
  },

  AUTHENTICATION_REQUIRED: {
    code: "AUTHENTICATION_REQUIRED",
    status: 401,
    classification: "authentication",
    retryable: false,
    defaultMessage: "Authentication is required.",
    exposeMessage: true,
  },

  INVALID_AUTHENTICATION: {
    code: "INVALID_AUTHENTICATION",
    status: 401,
    classification: "authentication",
    retryable: false,
    defaultMessage: "Authentication could not be verified.",
    exposeMessage: true,
  },

  PERMISSION_DENIED: {
    code: "PERMISSION_DENIED",
    status: 403,
    classification: "authorization",
    retryable: false,
    defaultMessage: "You do not have permission to perform this action.",
    exposeMessage: true,
  },

  RESOURCE_NOT_FOUND: {
    code: "RESOURCE_NOT_FOUND",
    status: 404,
    classification: "not_found",
    retryable: false,
    defaultMessage: "The requested resource was not found.",
    exposeMessage: true,
  },

  METHOD_NOT_ALLOWED: {
    code: "METHOD_NOT_ALLOWED",
    status: 405,
    classification: "validation",
    retryable: false,
    defaultMessage: "This request method is not supported.",
    exposeMessage: true,
  },

  CONFLICT: {
    code: "CONFLICT",
    status: 409,
    classification: "conflict",
    retryable: false,
    defaultMessage: "The request conflicts with the current resource state.",
    exposeMessage: true,
  },

  RATE_LIMIT_EXCEEDED: {
    code: "RATE_LIMIT_EXCEEDED",
    status: 429,
    classification: "rate_limit",
    retryable: true,
    defaultMessage: "Too many requests. Please try again later.",
    exposeMessage: true,
  },

  IDEMPOTENCY_CONFLICT: {
    code: "IDEMPOTENCY_CONFLICT",
    status: 409,
    classification: "conflict",
    retryable: false,
    defaultMessage: "This request conflicts with a previously submitted operation.",
    exposeMessage: true,
  },

  IDEMPOTENCY_IN_PROGRESS: {
    code: "IDEMPOTENCY_IN_PROGRESS",
    status: 409,
    classification: "conflict",
    retryable: true,
    defaultMessage: "This operation is already being processed.",
    exposeMessage: true,
  },

  BUSINESS_RULE_VIOLATION: {
    code: "BUSINESS_RULE_VIOLATION",
    status: 422,
    classification: "business_rule",
    retryable: false,
    defaultMessage: "The requested operation cannot be completed.",
    exposeMessage: true,
  },

  PAYMENT_FAILED: {
    code: "PAYMENT_FAILED",
    status: 422,
    classification: "payment",
    retryable: false,
    defaultMessage: "The payment could not be completed.",
    exposeMessage: true,
  },

  INSUFFICIENT_BALANCE: {
    code: "INSUFFICIENT_BALANCE",
    status: 422,
    classification: "business_rule",
    retryable: false,
    defaultMessage: "There is insufficient available balance.",
    exposeMessage: true,
  },

  INVALID_MONEY: {
    code: "INVALID_MONEY",
    status: 400,
    classification: "validation",
    retryable: false,
    defaultMessage: "The monetary amount or currency is invalid.",
    exposeMessage: true,
  },

  SERVICE_UNAVAILABLE: {
    code: "SERVICE_UNAVAILABLE",
    status: 503,
    classification: "dependency",
    retryable: true,
    defaultMessage: "The service is temporarily unavailable.",
    exposeMessage: true,
  },

  DEPENDENCY_FAILURE: {
    code: "DEPENDENCY_FAILURE",
    status: 503,
    classification: "dependency",
    retryable: true,
    defaultMessage: "A required service could not complete the request.",
    exposeMessage: false,
  },

  INTERNAL_ERROR: {
    code: "INTERNAL_ERROR",
    status: 500,
    classification: "internal",
    retryable: false,
    defaultMessage: "An unexpected error occurred.",
    exposeMessage: false,
  },
};

const SAFE_HTTP_STATUSES = new Set([
  400,
  401,
  403,
  404,
  405,
  409,
  410,
  413,
  415,
  422,
  429,
  500,
  502,
  503,
  504,
]);

const PUBLIC_DETAIL_KEY_ALLOWLIST = new Set([
  "field",
  "fields",
  "reason",
  "limit",
  "retryAfter",
  "resource",
]);

const MAX_PUBLIC_MESSAGE_LENGTH = 300;

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isSafePublicValue(
  value: unknown,
  depth = 0,
): boolean {
  if (depth > 3) return false;

  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return Number.isFinite(value as number) ||
      typeof value === "boolean" ||
      value === null;
  }

  if (typeof value === "string") {
    return value.length <= 200;
  }

  if (Array.isArray(value)) {
    return (
      value.length <= 20 &&
      value.every((item) =>
        isSafePublicValue(item, depth + 1)
      )
    );
  }

  if (isRecord(value)) {
    return Object.entries(value).every(([key, item]) =>
      PUBLIC_DETAIL_KEY_ALLOWLIST.has(key) &&
      isSafePublicValue(item, depth + 1)
    );
  }

  return false;
}

function sanitizePublicDetails(
  details: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!details) return undefined;

  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(details)) {
    if (
      PUBLIC_DETAIL_KEY_ALLOWLIST.has(key) &&
      isSafePublicValue(value)
    ) {
      result[key] = value;
    }
  }

  return Object.keys(result).length > 0
    ? result
    : undefined;
}

/**
 * Base application error.
 *
 * Only explicitly approved public messages and details should be
 * passed to clients. Never put passwords, tokens, PINs, secrets,
 * database records or payment credentials in public details.
 */
export class RewarioError extends Error {
  readonly code: RewarioErrorCode;
  readonly status: number;
  readonly classification: ErrorClassification;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  readonly exposeDetails: boolean;
  readonly isOperational = true;

  constructor(options: RewarioErrorOptions) {
    super(options.message);

    this.name = "RewarioError";
    this.code = options.code;

    const definition = ERROR_DEFINITIONS[options.code];

    this.status = SAFE_HTTP_STATUSES.has(
      options.status ?? definition.status,
    )
      ? options.status ?? definition.status
      : definition.status;

    this.classification = options.classification;
    this.retryable = options.retryable ?? definition.retryable;
    this.details = options.details;
    this.exposeDetails = options.exposeDetails ?? false;

    if (options.cause !== undefined) {
      Object.defineProperty(this, "cause", {
        value: options.cause,
        configurable: true,
        writable: true,
      });
    }

    Object.setPrototypeOf(this, new.target.prototype);
  }

  toPublicError(
    options: ErrorNormalizationOptions = {},
  ): PublicErrorDetail {
    const definition = ERROR_DEFINITIONS[this.code];

    return {
      code: this.code,
      message: definition.exposeMessage
        ? this.message.slice(0, MAX_PUBLIC_MESSAGE_LENGTH)
        : definition.defaultMessage,
      status: this.status,
      classification: this.classification,
      retryable: this.retryable,
      ...(this.exposeDetails && options.includeSafeDetails
        ? {
          details: sanitizePublicDetails(this.details),
        }
        : {}),
    };
  }
}

/**
 * Creates a validation error.
 */
export class RewarioValidationError extends RewarioError {
  constructor(
    message = "The submitted information is invalid.",
    details?: Record<string, unknown>,
  ) {
    super({
      code: "VALIDATION_ERROR",
      message,
      classification: "validation",
      details,
      exposeDetails: true,
    });

    this.name = "RewarioValidationError";
  }
}

/**
 * Creates a business-rule error.
 */
export class BusinessRuleError extends RewarioError {
  constructor(
    message = "The requested operation cannot be completed.",
    code:
      | "BUSINESS_RULE_VIOLATION"
      | "INSUFFICIENT_BALANCE"
      | "PAYMENT_FAILED" = "BUSINESS_RULE_VIOLATION",
  ) {
    super({
      code,
      message,
      classification: code === "PAYMENT_FAILED"
        ? "payment"
        : "business_rule",
    });

    this.name = "BusinessRuleError";
  }
}

/**
 * Creates a resource-not-found error.
 */
export class ResourceNotFoundError extends RewarioError {
  constructor(
    message = "The requested resource was not found.",
  ) {
    super({
      code: "RESOURCE_NOT_FOUND",
      message,
      classification: "not_found",
    });

    this.name = "ResourceNotFoundError";
  }
}

/**
 * Creates a generic conflict error.
 */
export class ConflictError extends RewarioError {
  constructor(
    message = "The request conflicts with the current resource state.",
  ) {
    super({
      code: "CONFLICT",
      message,
      classification: "conflict",
    });

    this.name = "ConflictError";
  }
}

/**
 * Safely reads a string property from an unknown object.
 */
function readString(
  value: unknown,
  key: string,
): string | undefined {
  if (!isRecord(value)) return undefined;

  const property = value[key];

  return typeof property === "string"
    ? property
    : undefined;
}

/**
 * Identifies errors from the shared authentication,
 * permission, rate-limit, idempotency, validation and money modules.
 *
 * Structural checks avoid unnecessary circular imports.
 */
function identifyKnownError(
  error: unknown,
): RewarioErrorCode | undefined {
  if (error instanceof RewarioError) {
    return error.code;
  }

  const name = readString(error, "name");
  const code = readString(error, "code");
  const status = isRecord(error) ? error.status : undefined;

  if (
    code === "IDEMPOTENCY_CONFLICT" ||
    code === "IDEMPOTENCY_IN_PROGRESS"
  ) {
    return code;
  }

  if (code === "IDEMPOTENCY_KEY_CONFLICT") {
    return "IDEMPOTENCY_CONFLICT";
  }

  if (
    name === "OrderLifecycleError" &&
    code === "ORDER_NOT_FOUND"
  ) {
    return "RESOURCE_NOT_FOUND";
  }

  if (
    name === "OrderLifecycleError" &&
    code === "ORDER_ALREADY_TERMINAL"
  ) {
    return "CONFLICT";
  }

  if (
    name === "PartnerError" &&
    code === "PARTNER_NOT_FOUND"
  ) {
    return "RESOURCE_NOT_FOUND";
  }

  const statusAwareErrorNames = new Set([
    "NotificationError",
    "MediaError",
    "RegionalError",
    "SecurityError",
    "GiftLifecycleError",
    "IdempotencyError",
    "AiError",
  ]);

  if (
    name &&
    statusAwareErrorNames.has(name) &&
    typeof status === "number" &&
    Number.isInteger(status) &&
    SAFE_HTTP_STATUSES.has(status)
  ) {
    switch (status) {
      case 400:
      case 413:
      case 415:
        return "VALIDATION_ERROR";
      case 401:
        return "AUTHENTICATION_REQUIRED";
      case 403:
        return "PERMISSION_DENIED";
      case 404:
      case 410:
        return "RESOURCE_NOT_FOUND";
      case 405:
        return "METHOD_NOT_ALLOWED";
      case 409:
        return "CONFLICT";
      case 422:
        return "BUSINESS_RULE_VIOLATION";
      case 429:
        return "RATE_LIMIT_EXCEEDED";
      case 500:
        return undefined;
      case 502:
      case 503:
      case 504:
        return "SERVICE_UNAVAILABLE";
    }
  }

  switch (name) {
    case "AuthenticationError":
      return "AUTHENTICATION_REQUIRED";

    case "PermissionError":
      return "PERMISSION_DENIED";

    case "PermissionDatabaseError":
    case "SupabaseConfigurationError":
      return "DEPENDENCY_FAILURE";

    case "RateLimitError":
      return "RATE_LIMIT_EXCEEDED";

    case "RateLimitStoreError":
    case "IdempotencyStoreError":
      return "SERVICE_UNAVAILABLE";

    case "ValidationError":
    case "RewarioValidationError":
      return "VALIDATION_ERROR";

    case "MoneyError":
      return "INVALID_MONEY";

    case "GiftLifecycleError":
      return "CONFLICT";

    case "OrderLifecycleError":
      return "BUSINESS_RULE_VIOLATION";

  }

  if (code) {
    const normalized = code.toUpperCase();

    if (
      normalized === "IDEMPOTENCY_CONFLICT" ||
      normalized === "IDEMPOTENCY_IN_PROGRESS"
    ) {
      return normalized;
    }

    if (normalized === "INVALID_MONEY") {
      return "INVALID_MONEY";
    }

    if (normalized.startsWith("INVALID_") ||
        normalized.endsWith("_INVALID") ||
        normalized.includes("VALIDATION")) {
      return "VALIDATION_ERROR";
    }

    if (normalized.includes("UNAVAILABLE") ||
        normalized.includes("PROVIDER_FAILURE") ||
        normalized.includes("DEPENDENCY")) {
      return "SERVICE_UNAVAILABLE";
    }
  }

  switch (name) {
    case "NotificationError":
    case "MediaError":
    case "RegionalError":
    case "SecurityError":
    case "AiError":
      return "VALIDATION_ERROR";

    case "AuditError":
      return code === "AUDIT_RECORD_CREATION_FAILED"
        ? undefined
        : "VALIDATION_ERROR";

    case "PartnerError":
      return "BUSINESS_RULE_VIOLATION";
  }

  return undefined;
}

/**
 * Classifies an unknown error without exposing its contents.
 */
export function classifyError(
  error: unknown,
): ErrorClassification {
  const code = identifyKnownError(error);

  if (code) {
    return ERROR_DEFINITIONS[code].classification;
  }

  return "internal";
}

/**
 * Returns the stable Rewario error code.
 * Unknown errors always become INTERNAL_ERROR.
 */
export function getErrorCode(
  error: unknown,
): RewarioErrorCode {
  return identifyKnownError(error) ?? "INTERNAL_ERROR";
}

/**
 * Returns a safe HTTP status for the error.
 */
export function getErrorStatus(
  error: unknown,
): number {
  if (error instanceof RewarioError) {
    return error.status;
  }

  const code = identifyKnownError(error);

  if (!code) return 500;

  const name = readString(error, "name");
  const status = isRecord(error) ? error.status : undefined;
  const statusAwareErrors = new Set([
    "NotificationError",
    "MediaError",
    "RegionalError",
    "SecurityError",
    "GiftLifecycleError",
    "IdempotencyError",
    "AiError",
  ]);

  if (
    name &&
    statusAwareErrors.has(name) &&
    typeof status === "number" &&
    Number.isInteger(status) &&
    SAFE_HTTP_STATUSES.has(status)
  ) {
    return status;
  }

  return ERROR_DEFINITIONS[code].status;
}

/**
 * Determines whether an error is an expected operational error.
 */
export function isOperationalError(
  error: unknown,
): boolean {
  if (error instanceof RewarioError) {
    return error.isOperational;
  }

  return identifyKnownError(error) !== undefined;
}

/**
 * Converts any error into a safe client-facing structure.
 *
 * Unknown errors never expose their original message.
 */
export function normalizeError(
  error: unknown,
  options: ErrorNormalizationOptions = {},
): PublicErrorDetail {
  if (error instanceof RewarioError) {
    return error.toPublicError(options);
  }

  const code = identifyKnownError(error);
  const definition = code
    ? ERROR_DEFINITIONS[code]
    : ERROR_DEFINITIONS.INTERNAL_ERROR;

  return {
    code: definition.code,
    message: definition.defaultMessage,
    status: getErrorStatus(error),
    classification: definition.classification,
    retryable: definition.retryable,
  };
}

/**
 * Returns a safe public message for logging or response handling.
 */
export function getPublicErrorMessage(
  error: unknown,
): string {
  return normalizeError(error).message;
}

/**
 * Type guard for Rewario application errors.
 */
export function isRewarioError(
  error: unknown,
): error is RewarioError {
  return error instanceof RewarioError;
}

/**
 * Provides the central error definitions for controlled
 * internal use, testing and consistent response mapping.
 */
export function getErrorDefinition(
  code: RewarioErrorCode,
): Readonly<ErrorDescriptor> {
  return ERROR_DEFINITIONS[code];
}
