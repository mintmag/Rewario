/**
 * Rewario — Shared Audit Infrastructure
 *
 * Defines a consistent audit-event structure for sensitive
 * business, financial, administrative and security operations.
 *
 * This module does not:
 * - Insert records into the database.
 * - Modify existing audit records.
 * - Grant administrative permissions.
 * - Replace database-level audit protections.
 *
 * Persistent audit storage will be implemented separately.
 */

export const AUDIT_CATEGORIES = [
  "authentication",
  "authorization",
  "administration",
  "customer",
  "gift",
  "gift_redemption",
  "order",
  "payment",
  "wallet",
  "ledger",
  "refund",
  "merchant",
  "supplier",
  "partner",
  "settlement",
  "marketplace",
  "procurement",
  "printing",
  "packaging",
  "delivery",
  "notification",
  "media",
  "ai",
  "pricing",
  "promotion",
  "rewards",
  "referral",
  "location",
  "support",
  "security",
  "system",
] as const;

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_SEVERITIES = [
  "info",
  "notice",
  "warning",
  "critical",
] as const;

export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

export const AUDIT_ACTOR_TYPES = [
  "customer",
  "super_admin",
  "admin",
  "staff",
  "merchant",
  "supplier",
  "partner",
  "system",
  "service",
  "anonymous",
] as const;

export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

export const AUDIT_OUTCOMES = [
  "success",
  "failure",
  "denied",
  "pending",
  "cancelled",
] as const;

export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const AUDIT_RESOURCE_TYPES = [
  "user",
  "profile",
  "role",
  "permission",
  "gift",
  "gift_redemption",
  "order",
  "payment",
  "wallet",
  "ledger_entry",
  "refund",
  "merchant",
  "supplier",
  "partner",
  "settlement",
  "marketplace_item",
  "delivery",
  "notification",
  "media",
  "promotion",
  "reward",
  "referral",
  "support_ticket",
  "location",
  "pricing_rule",
  "system_configuration",
  "other",
] as const;

export type AuditResourceType =
  (typeof AUDIT_RESOURCE_TYPES)[number];

export const AUDIT_ACTIONS = [
  "created",
  "viewed",
  "updated",
  "deleted",
  "activated",
  "deactivated",
  "approved",
  "rejected",
  "suspended",
  "unsuspended",
  "terminated",
  "assigned",
  "revoked",
  "invited",
  "logged_in",
  "logged_out",
  "login_failed",
  "permission_denied",
  "payment_initiated",
  "payment_confirmed",
  "payment_failed",
  "refund_initiated",
  "refund_completed",
  "refund_failed",
  "credit_added",
  "credit_deducted",
  "redemption_initiated",
  "redemption_completed",
  "redemption_failed",
  "order_confirmed",
  "order_cancelled",
  "order_dispatched",
  "order_delivered",
  "settlement_initiated",
  "settlement_completed",
  "settlement_failed",
  "webhook_received",
  "webhook_verified",
  "webhook_rejected",
  "configuration_changed",
  "security_alert",
  "data_exported",
  "data_imported",
  "other",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/* ------------------------------------------------------------------
 * Core interfaces
 * ------------------------------------------------------------------ */

export interface AuditActor {
  type: AuditActorType;
  id?: string | null;
  email?: string | null;
  role?: string | null;
  countryCode?: string | null;
  stateId?: string | null;
  cityId?: string | null;
}

export interface AuditResource {
  type: AuditResourceType;
  id: string;
  name?: string | null;
}

export interface AuditRequestContext {
  requestId?: string | null;
  correlationId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  method?: string | null;
  path?: string | null;
}

export interface AuditChange {
  field: string;
  previousValue?: unknown;
  newValue?: unknown;
}

export interface AuditEventInput {
  category: AuditCategory;
  action: AuditAction;
  severity?: AuditSeverity;
  outcome: AuditOutcome;
  actor: AuditActor;
  resource?: AuditResource | null;
  description: string;
  request?: AuditRequestContext | null;
  changes?: AuditChange[];
  metadata?: Record<string, unknown>;
  occurredAt?: string;
}

export interface AuditRecord {
  eventId: string;
  category: AuditCategory;
  action: AuditAction;
  severity: AuditSeverity;
  outcome: AuditOutcome;
  actor: AuditActor;
  resource: AuditResource | null;
  description: string;
  request: AuditRequestContext | null;
  changes: AuditChange[];
  metadata: Record<string, unknown>;
  occurredAt: string;
  schemaVersion: 1;
}

export interface AuditValidationOptions {
  maxDescriptionLength?: number;
  maxChanges?: number;
  maxMetadataEntries?: number;
}

export interface AuditMetadataOptions {
  maxDepth?: number;
  maxEntries?: number;
  maxStringLength?: number;
}

export class AuditError extends Error {
  public readonly code:
    | "INVALID_AUDIT_CATEGORY"
    | "INVALID_AUDIT_ACTION"
    | "INVALID_AUDIT_ACTOR"
    | "INVALID_AUDIT_RESOURCE"
    | "INVALID_AUDIT_OUTCOME"
    | "INVALID_AUDIT_SEVERITY"
    | "INVALID_AUDIT_DESCRIPTION"
    | "INVALID_AUDIT_TIMESTAMP"
    | "INVALID_AUDIT_REQUEST"
    | "INVALID_AUDIT_CHANGE"
    | "INVALID_AUDIT_METADATA"
    | "AUDIT_RECORD_CREATION_FAILED";

  public readonly details?: Record<string, unknown>;

  constructor(
    code: AuditError["code"],
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AuditError";
    this.code = code;
    this.details = details;
  }
}

/* ------------------------------------------------------------------
 * Type guards
 * ------------------------------------------------------------------ */

export function isAuditCategory(
  value: unknown,
): value is AuditCategory {
  return (
    typeof value === "string" &&
    (AUDIT_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isAuditSeverity(
  value: unknown,
): value is AuditSeverity {
  return (
    typeof value === "string" &&
    (AUDIT_SEVERITIES as readonly string[]).includes(value)
  );
}

export function isAuditActorType(
  value: unknown,
): value is AuditActorType {
  return (
    typeof value === "string" &&
    (AUDIT_ACTOR_TYPES as readonly string[]).includes(value)
  );
}

export function isAuditOutcome(
  value: unknown,
): value is AuditOutcome {
  return (
    typeof value === "string" &&
    (AUDIT_OUTCOMES as readonly string[]).includes(value)
  );
}

export function isAuditResourceType(
  value: unknown,
): value is AuditResourceType {
  return (
    typeof value === "string" &&
    (AUDIT_RESOURCE_TYPES as readonly string[]).includes(value)
  );
}

export function isAuditAction(
  value: unknown,
): value is AuditAction {
  return (
    typeof value === "string" &&
    (AUDIT_ACTIONS as readonly string[]).includes(value)
  );
}

/* ------------------------------------------------------------------
 * Sensitive-data protection
 * ------------------------------------------------------------------ */

const SENSITIVE_AUDIT_KEYS = new Set([
  "password",
  "password_hash",
  "secret",
  "client_secret",
  "api_key",
  "apikey",
  "access_token",
  "refresh_token",
  "authorization",
  "private_key",
  "webhook_secret",
  "signature",
  "pin",
  "otp",
  "verification_code",
  "reveal_code",
  "redemption_secret",
  "cvv",
  "cvc",
  "card_number",
  "full_card_number",
  "bank_account_number",
  "account_number",
  "security_answer",
]);

const REDACTED = "[REDACTED]";
const MAX_AUDIT_DEPTH = 10;

function normalizeSensitiveKey(key: string): string {
  return key
    .toLowerCase()
    .replace(/[-\s]/g, "_");
}

function sanitizeAuditValue(
  value: unknown,
  depth: number,
  counter: { entries: number },
  options: Required<AuditMetadataOptions>,
): unknown {
  if (counter.entries >= options.maxEntries) {
    return "[TRUNCATED]";
  }

  counter.entries += 1;

  if (value === null || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === "string") {
    return value.slice(0, options.maxStringLength);
  }

  if (typeof value !== "object") {
    return undefined;
  }

  if (depth >= options.maxDepth) {
    return "[MAX_DEPTH]";
  }

  if (Array.isArray(value)) {
    const output: unknown[] = [];

    for (const item of value) {
      if (counter.entries >= options.maxEntries) {
        output.push("[TRUNCATED]");
        break;
      }

      output.push(
        sanitizeAuditValue(
          item,
          depth + 1,
          counter,
          options,
        ),
      );
    }

    return output;
  }

  const output: Record<string, unknown> = {};

  for (const [key, item] of Object.entries(value)) {
    if (counter.entries >= options.maxEntries) {
      output._truncated = true;
      break;
    }

    if (SENSITIVE_AUDIT_KEYS.has(normalizeSensitiveKey(key))) {
      output[key] = REDACTED;
      continue;
    }

    const sanitized = sanitizeAuditValue(
      item,
      depth + 1,
      counter,
      options,
    );

    if (sanitized !== undefined) {
      output[key] = sanitized;
    }
  }

  return output;
}

export function sanitizeAuditMetadata(
  metadata: unknown,
  options: AuditMetadataOptions = {},
): Record<string, unknown> {
  if (
    metadata === null ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    (
      Object.getPrototypeOf(metadata) !== Object.prototype &&
      Object.getPrototypeOf(metadata) !== null
    )
  ) {
    throw new AuditError(
      "INVALID_AUDIT_METADATA",
      "Audit metadata must be a plain object.",
    );
  }

  const normalized: Required<AuditMetadataOptions> = {
    maxDepth: options.maxDepth ?? 5,
    maxEntries: options.maxEntries ?? 200,
    maxStringLength: options.maxStringLength ?? 2000,
  };

  if (
    !Number.isInteger(normalized.maxDepth) ||
    normalized.maxDepth < 1 ||
    normalized.maxDepth > MAX_AUDIT_DEPTH ||
    !Number.isInteger(normalized.maxEntries) ||
    normalized.maxEntries < 1 ||
    normalized.maxEntries > 2000 ||
    !Number.isInteger(normalized.maxStringLength) ||
    normalized.maxStringLength < 1 ||
    normalized.maxStringLength > 20000
  ) {
    throw new AuditError(
      "INVALID_AUDIT_METADATA",
      "Audit metadata sanitization limits are invalid.",
    );
  }

  const result = sanitizeAuditValue(
    metadata,
    0,
    { entries: 0 },
    normalized,
  );

  if (
    result === null ||
    typeof result !== "object" ||
    Array.isArray(result)
  ) {
    throw new AuditError(
      "INVALID_AUDIT_METADATA",
      "Audit metadata could not be sanitized.",
    );
  }

  return result as Record<string, unknown>;
}

/* ------------------------------------------------------------------
 * Actor validation
 * ------------------------------------------------------------------ */

export function validateAuditActor(
  actor: unknown,
): AuditActor {
  if (
    actor === null ||
    typeof actor !== "object" ||
    Array.isArray(actor)
  ) {
    throw new AuditError(
      "INVALID_AUDIT_ACTOR",
      "The audit actor must be an object.",
    );
  }

  const value = actor as Record<string, unknown>;

  if (!isAuditActorType(value.type)) {
    throw new AuditError(
      "INVALID_AUDIT_ACTOR",
      "The audit actor type is invalid.",
    );
  }

  const requiresActorId = [
    "customer",
    "super_admin",
    "admin",
    "staff",
    "merchant",
    "supplier",
    "partner",
  ].includes(value.type);

  if (
    requiresActorId &&
    (
      typeof value.id !== "string" ||
      value.id.trim().length === 0 ||
      value.id.length > 150
    )
  ) {
    throw new AuditError(
      "INVALID_AUDIT_ACTOR",
      "An authenticated audit actor must have a valid identifier.",
    );
  }

  if (
    value.id !== undefined &&
    value.id !== null &&
    (
      typeof value.id !== "string" ||
      value.id.length > 150
    )
  ) {
    throw new AuditError(
      "INVALID_AUDIT_ACTOR",
      "The audit actor identifier is invalid.",
    );
  }

  if (
    value.email !== undefined &&
    value.email !== null &&
    (
      typeof value.email !== "string" ||
      value.email.length > 254
    )
  ) {
    throw new AuditError(
      "INVALID_AUDIT_ACTOR",
      "The audit actor email is invalid.",
    );
  }

  return {
    type: value.type,
    id: value.id as string | null | undefined,
    email: value.email as string | null | undefined,
    role: validateOptionalString(value.role, 100),
    countryCode: validateOptionalString(value.countryCode, 2),
    stateId: validateOptionalString(value.stateId, 100),
    cityId: validateOptionalString(value.cityId, 100),
  };
}

/* ------------------------------------------------------------------
 * Resource validation
 * ------------------------------------------------------------------ */

export function validateAuditResource(
  resource: unknown,
): AuditResource | null {
  if (resource === undefined || resource === null) {
    return null;
  }

  if (
    typeof resource !== "object" ||
    Array.isArray(resource)
  ) {
    throw new AuditError(
      "INVALID_AUDIT_RESOURCE",
      "The audit resource must be an object.",
    );
  }

  const value = resource as Record<string, unknown>;

  if (!isAuditResourceType(value.type)) {
    throw new AuditError(
      "INVALID_AUDIT_RESOURCE",
      "The audit resource type is invalid.",
    );
  }

  if (
    typeof value.id !== "string" ||
    value.id.trim().length === 0 ||
    value.id.length > 200
  ) {
    throw new AuditError(
      "INVALID_AUDIT_RESOURCE",
      "The audit resource identifier is invalid.",
    );
  }

  return {
    type: value.type,
    id: value.id.trim(),
    name: validateOptionalString(value.name, 200),
  };
}

/* ------------------------------------------------------------------
 * Request context validation
 * ------------------------------------------------------------------ */

function validateOptionalString(
  value: unknown,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (
    typeof value !== "string" ||
    value.length > maxLength
  ) {
    throw new AuditError(
      "INVALID_AUDIT_REQUEST",
      "An optional audit text field is invalid.",
    );
  }

  return value.trim() || null;
}

function sanitizeIpAddress(
  value: unknown,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value !== "string" || value.length > 64) {
    throw new AuditError(
      "INVALID_AUDIT_REQUEST",
      "The audit IP address field is invalid.",
    );
  }

  const normalized = value.trim();

  // This checks basic address formatting only.
  // It is not a substitute for trusted proxy configuration.
  const ipv4Parts = normalized.split(".");
  const ipv4 =
    ipv4Parts.length === 4 &&
    ipv4Parts.every((part) =>
      /^(0|[1-9]\\d{0,2})$/.test(part) &&
      Number(part) <= 255
    );

  let ipv6 = false;

  if (normalized.includes(":")) {
    try {
      const parsed = new URL(`http://[${normalized}]/`);
      ipv6 =
        parsed.hostname.startsWith("[") &&
        parsed.hostname.endsWith("]");
    } catch {
      ipv6 = false;
    }
  }

  if (!ipv4 && !ipv6) {
    return null;
  }

  return normalized;
}

export function validateAuditRequestContext(
  request: unknown,
): AuditRequestContext | null {
  if (request === undefined || request === null) {
    return null;
  }

  if (
    typeof request !== "object" ||
    Array.isArray(request)
  ) {
    throw new AuditError(
      "INVALID_AUDIT_REQUEST",
      "The audit request context must be an object.",
    );
  }

  const value = request as Record<string, unknown>;

  const method = validateOptionalString(value.method, 12);

  if (
    method !== null &&
    !/^[A-Z]+$/.test(method.toUpperCase())
  ) {
    throw new AuditError(
      "INVALID_AUDIT_REQUEST",
      "The audit request method is invalid.",
    );
  }

  const path = validateOptionalString(value.path, 500);

  // Do not store query strings because they may contain secrets.
  const safePath = path?.split("?")[0] ?? null;

  return {
    requestId: validateOptionalString(value.requestId, 150),
    correlationId: validateOptionalString(
      value.correlationId,
      150,
    ),
    ipAddress: sanitizeIpAddress(value.ipAddress),
    userAgent: validateOptionalString(value.userAgent, 1000),
    method: method?.toUpperCase() ?? null,
    path: safePath,
  };
}

/* ------------------------------------------------------------------
 * Change validation
 * ------------------------------------------------------------------ */

export function validateAuditChanges(
  changes: unknown,
  maxChanges = 100,
): AuditChange[] {
  if (changes === undefined || changes === null) {
    return [];
  }

  if (
    !Array.isArray(changes) ||
    changes.length > maxChanges
  ) {
    throw new AuditError(
      "INVALID_AUDIT_CHANGE",
      "The audit change list is invalid or exceeds its limit.",
    );
  }

  return changes.map((change) => {
    if (
      change === null ||
      typeof change !== "object" ||
      Array.isArray(change)
    ) {
      throw new AuditError(
        "INVALID_AUDIT_CHANGE",
        "An audit change must be an object.",
      );
    }

    const value = change as Record<string, unknown>;

    if (
      typeof value.field !== "string" ||
      value.field.trim().length === 0 ||
      value.field.length > 150
    ) {
      throw new AuditError(
        "INVALID_AUDIT_CHANGE",
        "An audit change field name is invalid.",
      );
    }

    const field = value.field.trim();

    if (SENSITIVE_AUDIT_KEYS.has(normalizeSensitiveKey(field))) {
      return {
        field,
        previousValue: REDACTED,
        newValue: REDACTED,
      };
    }

    const sanitized = sanitizeAuditMetadata(
      {
        previousValue: value.previousValue,
        newValue: value.newValue,
      },
      {
        maxDepth: 4,
        maxEntries: 50,
        maxStringLength: 2000,
      },
    );

    return {
      field,
      previousValue: sanitized.previousValue,
      newValue: sanitized.newValue,
    };
  });
}

/* ------------------------------------------------------------------
 * Audit event validation
 * ------------------------------------------------------------------ */

export function validateAuditEvent(
  input: unknown,
  options: AuditValidationOptions = {},
): Omit<AuditRecord, "eventId" | "schemaVersion"> {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    throw new AuditError(
      "INVALID_AUDIT_DESCRIPTION",
      "The audit event must be an object.",
    );
  }

  const value = input as Record<string, unknown>;

  if (!isAuditCategory(value.category)) {
    throw new AuditError(
      "INVALID_AUDIT_CATEGORY",
      "The audit event category is invalid.",
    );
  }

  if (!isAuditAction(value.action)) {
    throw new AuditError(
      "INVALID_AUDIT_ACTION",
      "The audit event action is invalid.",
    );
  }

  if (!isAuditOutcome(value.outcome)) {
    throw new AuditError(
      "INVALID_AUDIT_OUTCOME",
      "The audit event outcome is invalid.",
    );
  }

  const severity =
    value.severity === undefined
      ? "info"
      : value.severity;

  if (!isAuditSeverity(severity)) {
    throw new AuditError(
      "INVALID_AUDIT_SEVERITY",
      "The audit event severity is invalid.",
    );
  }

  const description = value.description;

  const maxDescriptionLength =
    options.maxDescriptionLength ?? 1000;

  if (
    typeof description !== "string" ||
    description.trim().length === 0 ||
    description.length > maxDescriptionLength
  ) {
    throw new AuditError(
      "INVALID_AUDIT_DESCRIPTION",
      "The audit event description is missing or invalid.",
    );
  }

  const occurredAt =
    value.occurredAt === undefined
      ? new Date().toISOString()
      : value.occurredAt;

  if (
    typeof occurredAt !== "string" ||
    Number.isNaN(Date.parse(occurredAt))
  ) {
    throw new AuditError(
      "INVALID_AUDIT_TIMESTAMP",
      "The audit event timestamp is invalid.",
    );
  }

  const metadata =
    value.metadata === undefined
      ? {}
      : sanitizeAuditMetadata(value.metadata, {
          maxEntries: options.maxMetadataEntries ?? 200,
        });

  return {
    category: value.category,
    action: value.action,
    severity,
    outcome: value.outcome,
    actor: validateAuditActor(value.actor),
    resource: validateAuditResource(value.resource),
    description: description.trim(),
    request: validateAuditRequestContext(value.request),
    changes: validateAuditChanges(
      value.changes,
      options.maxChanges ?? 100,
    ),
    metadata,
    occurredAt: new Date(occurredAt).toISOString(),
  };
}

/* ------------------------------------------------------------------
 * Audit record creation
 * ------------------------------------------------------------------ */

function generateAuditEventId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }

  throw new AuditError(
    "AUDIT_RECORD_CREATION_FAILED",
    "A cryptographically secure event identifier could not be generated.",
  );
}

export function createAuditRecord(
  input: AuditEventInput,
  options: AuditValidationOptions = {},
): AuditRecord {
  const validated = validateAuditEvent(input, options);

  return {
    eventId: generateAuditEventId(),
    ...validated,
    schemaVersion: 1,
  };
}

/* ------------------------------------------------------------------
 * Security and severity helpers
 * ------------------------------------------------------------------ */

export function getRecommendedAuditSeverity(
  category: AuditCategory,
  outcome: AuditOutcome,
): AuditSeverity {
  if (
    outcome === "denied" ||
    outcome === "failure"
  ) {
    if (
      category === "security" ||
      category === "authorization" ||
      category === "ledger" ||
      category === "payment"
    ) {
      return "critical";
    }

    return "warning";
  }

  if (outcome === "pending") {
    return "notice";
  }

  return "info";
}

export function isHighRiskAuditEvent(
  record: Pick<
    AuditRecord,
    "category" | "severity" | "action" | "resource"
  >,
): boolean {
  if (
    record.severity === "critical" ||
    record.category === "security" ||
    record.category === "ledger"
  ) {
    return true;
  }

  return (
    record.resource?.type === "role" ||
    record.resource?.type === "permission" ||
    [
      "permission_denied",
      "security_alert",
      "refund_completed",
      "credit_deducted",
      "settlement_completed",
    ].includes(record.action)
  );
}

export function isFinancialAuditEvent(
  category: AuditCategory,
): boolean {
  return [
    "payment",
    "wallet",
    "ledger",
    "refund",
    "settlement",
    "gift_redemption",
  ].includes(category);
}

/* ------------------------------------------------------------------
 * Error recognition
 * ------------------------------------------------------------------ */

export function getAuditError(
  error: unknown,
): AuditError | null {
  if (error instanceof AuditError) {
    return error;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AuditError" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error as AuditError;
  }

  return null;
}

export function isAuditError(
  error: unknown,
): error is AuditError {
  return getAuditError(error) !== null;
}
