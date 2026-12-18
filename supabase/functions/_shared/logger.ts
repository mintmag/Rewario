
/**
 * REWARIO
 * Shared Edge Function Logger
 *
 * Responsibilities:
 * - Structured JSON logging.
 * - Consistent log levels.
 * - Request correlation.
 * - Error normalization.
 * - Sensitive-data redaction.
 * - Production-safe output.
 *
 * SECURITY:
 * Never log authentication secrets, gift PINs,
 * redemption secrets, payment credentials or
 * private gift-message contents.
 */

export type LogLevel =
  | "debug"
  | "info"
  | "warn"
  | "error"
  | "critical";

export type LogEnvironment =
  | "development"
  | "staging"
  | "production"
  | "test";

export interface LoggerContext {
  requestId?: string;
  functionName?: string;
  operation?: string;
  userId?: string;
  environment?: LogEnvironment;
  metadata?: Record<string, unknown>;
}

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  service: "rewario";
  message: string;
  requestId?: string;
  functionName?: string;
  operation?: string;
  userId?: string;
  environment: LogEnvironment;
  metadata?: Record<string, unknown>;
  error?: {
    name: string;
    message: string;
    code?: string;
    status?: number;
  };
}

export interface LoggerOptions {
  environment?: LogEnvironment;
  minimumLevel?: LogLevel;
  context?: LoggerContext;
  sink?: (entry: LogEntry) => void;
}

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  critical: 50,
};

const SENSITIVE_KEY_PATTERN =
  /password|passwd|secret|token|authorization|cookie|credential|private.?key|api.?key|pin|otp|cvv|cvc|card.?number|account.?number|bank.?account|redemption.?code|access.?code|gift.?code|reveal.?code|message.?body|message.?content|voice.?transcript/i;

const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 30;
const MAX_STRING_LENGTH = 2000;
const MAX_OBJECT_KEYS = 50;

const DEFAULT_MINIMUM_LEVEL: LogLevel = "info";

function isLogLevel(value: unknown): value is LogLevel {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(
      LEVEL_PRIORITY,
      value,
    )
  );
}

function detectEnvironment(): LogEnvironment {
  let value: string | undefined;

  // Environment access may be unavailable in restricted test runtimes.
  // Logging must remain usable even when optional environment metadata
  // cannot be read.
  try {
    value = Deno.env.get("REWARIO_ENVIRONMENT");
  } catch {
    value = undefined;
  }

  if (
    value === "development" ||
    value === "staging" ||
    value === "production" ||
    value === "test"
  ) {
    return value;
  }

  return "production";
}

function safeString(value: string): string {
  if (value.length > MAX_STRING_LENGTH) {
    return `${value.slice(0, MAX_STRING_LENGTH)}...[truncated]`;
  }

  return value;
}

/**
 * Redact sensitive fields recursively.
 */
export function redactSensitiveData(
  value: unknown,
  depth = 0,
): unknown {
  if (depth > MAX_DEPTH) {
    return "[MAX_DEPTH_REACHED]";
  }

  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }

  if (typeof value === "string") {
    return safeString(value);
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (value instanceof Error) {
    return sanitizeError(value);
  }

  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) =>
        redactSensitiveData(item, depth + 1)
      );
  }

  if (typeof value === "object") {
    const output: Record<string, unknown> = {};

    let count = 0;

    for (const [key, item] of Object.entries(value)) {
      if (count >= MAX_OBJECT_KEYS) {
        output["__truncated"] = true;
        break;
      }

      if (SENSITIVE_KEY_PATTERN.test(key)) {
        output[key] = "[REDACTED]";
      } else {
        output[key] = redactSensitiveData(
          item,
          depth + 1,
        );
      }

      count++;
    }

    return output;
  }

  return String(value);
}

/**
 * Normalize an Error object for safe logging.
 */
export function sanitizeError(error: unknown): {
  name: string;
  message: string;
  code?: string;
  status?: number;
} {
  if (!(error instanceof Error)) {
    return {
      name: "UnknownError",
      message: "An unknown error occurred.",
    };
  }

  const result: {
    name: string;
    message: string;
    code?: string;
    status?: number;
  } = {
    name: safeString(error.name),
    message: safeString(error.message),
  };

  const candidate = error as Error & {
    code?: unknown;
    status?: unknown;
  };

  if (typeof candidate.code === "string") {
    result.code = safeString(candidate.code);
  }

  if (
    typeof candidate.status === "number" &&
    Number.isFinite(candidate.status)
  ) {
    result.status = candidate.status;
  }

  return result;
}

/**
 * Sanitize logger context.
 */
function sanitizeContext(
  context?: LoggerContext,
): Partial<LogEntry> {
  if (!context) {
    return {};
  }

  const result: Partial<LogEntry> = {};

  if (context.requestId) {
    result.requestId = safeString(context.requestId);
  }

  if (context.functionName) {
    result.functionName = safeString(
      context.functionName,
    );
  }

  if (context.operation) {
    result.operation = safeString(context.operation);
  }

  if (context.userId) {
    result.userId = safeString(context.userId);
  }

  if (context.environment) {
    result.environment = context.environment;
  }

  if (context.metadata) {
    result.metadata = redactSensitiveData(
      context.metadata,
    ) as Record<string, unknown>;
  }

  return result;
}

/**
 * Default output sink.
 *
 * Structured JSON is written to the Edge Function
 * runtime logs.
 */
function defaultSink(entry: LogEntry): void {
  const serialized = JSON.stringify(entry);

  switch (entry.level) {
    case "debug":
      console.debug(serialized);
      break;

    case "info":
      console.info(serialized);
      break;

    case "warn":
      console.warn(serialized);
      break;

    case "error":
    case "critical":
      console.error(serialized);
      break;
  }
}

export class RewarioLogger {
  private readonly environment: LogEnvironment;
  private readonly minimumLevel: LogLevel;
  private readonly context: LoggerContext;
  private readonly sink: (entry: LogEntry) => void;

  constructor(options: LoggerOptions = {}) {
    this.environment =
      options.environment ?? detectEnvironment();

    this.minimumLevel =
      options.minimumLevel ??
      DEFAULT_MINIMUM_LEVEL;

    this.context = options.context ?? {};
    this.sink = options.sink ?? defaultSink;
  }

  private shouldLog(level: LogLevel): boolean {
    return (
      LEVEL_PRIORITY[level] >=
      LEVEL_PRIORITY[this.minimumLevel]
    );
  }

  private write(
    level: LogLevel,
    message: string,
    metadata?: Record<string, unknown>,
    error?: unknown,
  ): void {
    if (!this.shouldLog(level)) {
      return;
    }

    const mergedMetadata = {
      ...(this.context.metadata ?? {}),
      ...(metadata ?? {}),
    };

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service: "rewario",
      message: safeString(message),
      environment: this.environment,
      ...sanitizeContext(this.context),
    };

    if (Object.keys(mergedMetadata).length > 0) {
      entry.metadata = redactSensitiveData(
        mergedMetadata,
      ) as Record<string, unknown>;
    }

    if (error !== undefined) {
      entry.error = sanitizeError(error);
    }

    try {
      this.sink(entry);
    } catch {
      // Logging failure must not crash the business operation.
      console.error(
        JSON.stringify({
          service: "rewario",
          level: "error",
          message: "Logger output failed.",
          timestamp: new Date().toISOString(),
        }),
      );
    }
  }

  debug(
    message: string,
    metadata?: Record<string, unknown>,
  ): void {
    this.write("debug", message, metadata);
  }

  info(
    message: string,
    metadata?: Record<string, unknown>,
  ): void {
    this.write("info", message, metadata);
  }

  warn(
    message: string,
    metadata?: Record<string, unknown>,
  ): void {
    this.write("warn", message, metadata);
  }

  error(
    message: string,
    error?: unknown,
    metadata?: Record<string, unknown>,
  ): void {
    this.write("error", message, metadata, error);
  }

  critical(
    message: string,
    error?: unknown,
    metadata?: Record<string, unknown>,
  ): void {
    this.write("critical", message, metadata, error);
  }

  /**
   * Create a logger that inherits this logger's context
   * and adds request-specific or operation-specific data.
   */
  child(context: LoggerContext): RewarioLogger {
    return new RewarioLogger({
      environment: this.environment,
      minimumLevel: this.minimumLevel,
      context: {
        ...this.context,
        ...context,
        metadata: {
          ...(this.context.metadata ?? {}),
          ...(context.metadata ?? {}),
        },
      },
      sink: this.sink,
    });
  }
}

/**
 * Create the application-wide shared logger.
 */
export function createLogger(
  options: LoggerOptions = {},
): RewarioLogger {
  return new RewarioLogger(options);
}

/**
 * Generate a correlation ID for an incoming request.
 *
 * Existing IDs are accepted only when they match
 * the expected safe format.
 */
export function getRequestCorrelationId(
  request: Request,
): string {
  const supplied =
    request.headers.get("x-request-id");

  if (
    supplied &&
    /^[a-zA-Z0-9_-]{8,100}$/.test(supplied)
  ) {
    return supplied;
  }

  return crypto.randomUUID();
}

/**
 * Identify logging-related errors safely.
 */
export function getSafeErrorMessage(
  error: unknown,
): string {
  return sanitizeError(error).message;
}

/**
 * Default shared Rewario logger.
 */
export const logger = createLogger();
