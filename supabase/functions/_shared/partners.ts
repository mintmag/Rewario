/**
 * Rewario — Shared Partner Infrastructure
 *
 * Provides shared partner classifications, eligibility rules,
 * service compatibility checks, reference validation and
 * safe metadata handling.
 *
 * This module does not:
 * - Register or approve partners.
 * - Make external API requests.
 * - Process payments or settlements.
 * - Verify webhook signatures.
 * - Grant database permissions.
 */

export const PARTNER_TYPES = [
  "merchant",
  "marketplace_supplier",
  "delivery_provider",
  "printing_provider",
  "packaging_provider",
  "procurement_supplier",
  "travel_provider",
  "mobility_provider",
  "payment_provider",
  "telecommunications_provider",
  "notification_provider",
  "technology_provider",
] as const;

export type PartnerType = (typeof PARTNER_TYPES)[number];

export const PARTNER_STATUSES = [
  "draft",
  "pending_review",
  "under_review",
  "approved",
  "active",
  "temporarily_suspended",
  "suspended",
  "rejected",
  "terminated",
] as const;

export type PartnerStatus = (typeof PARTNER_STATUSES)[number];

export const PARTNER_CAPABILITIES = [
  "gift_redemption",
  "voucher_issuance",
  "product_supply",
  "inventory_management",
  "procurement",
  "printing",
  "packaging",
  "pickup",
  "delivery",
  "same_day_delivery",
  "scheduled_delivery",
  "travel_booking",
  "airline_ticketing",
  "ride_booking",
  "payment_collection",
  "payment_processing",
  "merchant_settlement",
  "airtime_fulfilment",
  "data_fulfilment",
  "sms_delivery",
  "whatsapp_delivery",
  "email_delivery",
  "voice_call_delivery",
  "webhook_integration",
  "api_integration",
] as const;

export type PartnerCapability =
  (typeof PARTNER_CAPABILITIES)[number];

export const PARTNER_SERVICE_TYPES = [
  "digital_gifts",
  "physical_gifts",
  "marketplace",
  "gift_redemption",
  "procurement",
  "printing",
  "packaging",
  "delivery",
  "travel",
  "mobility",
  "payments",
  "airtime",
  "data",
  "notifications",
] as const;

export type PartnerServiceType =
  (typeof PARTNER_SERVICE_TYPES)[number];

export const PARTNER_INTEGRATION_STATUSES = [
  "not_configured",
  "pending",
  "testing",
  "connected",
  "degraded",
  "disconnected",
  "disabled",
] as const;

export type PartnerIntegrationStatus =
  (typeof PARTNER_INTEGRATION_STATUSES)[number];

export const PARTNER_SETTLEMENT_STATUSES = [
  "not_applicable",
  "pending",
  "active",
  "on_hold",
  "suspended",
  "terminated",
] as const;

export type PartnerSettlementStatus =
  (typeof PARTNER_SETTLEMENT_STATUSES)[number];

export interface PartnerLocation {
  countryCode: string;
  stateId?: string | null;
  cityId?: string | null;
}

export interface PartnerServiceConfiguration {
  serviceType: PartnerServiceType;
  enabled: boolean;
  countryCodes: string[];
  capabilities: PartnerCapability[];
}

export interface PartnerLifecycleRecord {
  id: string;
  partnerCode: string;
  name: string;
  type: PartnerType;
  status: PartnerStatus;
  countryCodes: string[];
  capabilities: PartnerCapability[];
  services: PartnerServiceConfiguration[];
  integrationStatus: PartnerIntegrationStatus;
  settlementStatus: PartnerSettlementStatus;
  approvedAt?: string | null;
  activatedAt?: string | null;
  suspendedAt?: string | null;
  terminatedAt?: string | null;
}

export interface PartnerEligibilityRequest {
  partner: PartnerLifecycleRecord;
  serviceType: PartnerServiceType;
  countryCode: string;
  requiredCapabilities?: PartnerCapability[];
  requireIntegration?: boolean;
  requireSettlement?: boolean;
}

export interface PartnerEligibilityResult {
  eligible: boolean;
  reasons: string[];
  partnerId: string;
  serviceType: PartnerServiceType;
  countryCode: string;
}

export interface PartnerWebhookReference {
  partnerId: string;
  eventId: string;
  eventType: string;
  externalReference: string;
  occurredAt: string;
}

export interface PartnerExternalReference {
  partnerId: string;
  externalId: string;
  referenceType: string;
}

export interface PartnerErrorOptions {
  details?: Record<string, unknown>;
}

export class PartnerError extends Error {
  public readonly code:
    | "INVALID_PARTNER_TYPE"
    | "INVALID_PARTNER_STATUS"
    | "INVALID_PARTNER_CAPABILITY"
    | "INVALID_PARTNER_SERVICE"
    | "INVALID_PARTNER_COUNTRY"
    | "PARTNER_NOT_FOUND"
    | "PARTNER_NOT_APPROVED"
    | "PARTNER_NOT_ACTIVE"
    | "PARTNER_SUSPENDED"
    | "PARTNER_TERMINATED"
    | "PARTNER_SERVICE_DISABLED"
    | "PARTNER_COUNTRY_UNSUPPORTED"
    | "PARTNER_CAPABILITY_MISSING"
    | "PARTNER_INTEGRATION_UNAVAILABLE"
    | "PARTNER_SETTLEMENT_UNAVAILABLE"
    | "INVALID_PARTNER_REFERENCE"
    | "INVALID_PARTNER_WEBHOOK"
    | "INVALID_PARTNER_TIMESTAMP"
    | "INVALID_PARTNER_METADATA";

  public readonly details?: Record<string, unknown>;

  constructor(
    code: PartnerError["code"],
    message: string,
    options: PartnerErrorOptions = {},
  ) {
    super(message);
    this.name = "PartnerError";
    this.code = code;
    this.details = options.details;
  }
}

/* ------------------------------------------------------------------
 * Type guards
 * ------------------------------------------------------------------ */

export function isPartnerType(value: unknown): value is PartnerType {
  return (
    typeof value === "string" &&
    (PARTNER_TYPES as readonly string[]).includes(value)
  );
}

export function isPartnerStatus(
  value: unknown,
): value is PartnerStatus {
  return (
    typeof value === "string" &&
    (PARTNER_STATUSES as readonly string[]).includes(value)
  );
}

export function isPartnerCapability(
  value: unknown,
): value is PartnerCapability {
  return (
    typeof value === "string" &&
    (PARTNER_CAPABILITIES as readonly string[]).includes(value)
  );
}

export function isPartnerServiceType(
  value: unknown,
): value is PartnerServiceType {
  return (
    typeof value === "string" &&
    (PARTNER_SERVICE_TYPES as readonly string[]).includes(value)
  );
}

export function isPartnerIntegrationStatus(
  value: unknown,
): value is PartnerIntegrationStatus {
  return (
    typeof value === "string" &&
    (PARTNER_INTEGRATION_STATUSES as readonly string[]).includes(value)
  );
}

export function isPartnerSettlementStatus(
  value: unknown,
): value is PartnerSettlementStatus {
  return (
    typeof value === "string" &&
    (PARTNER_SETTLEMENT_STATUSES as readonly string[]).includes(value)
  );
}

/* ------------------------------------------------------------------
 * Partner status rules
 * ------------------------------------------------------------------ */

export function isPartnerApproved(
  status: PartnerStatus,
): boolean {
  return [
    "approved",
    "active",
    "temporarily_suspended",
    "suspended",
  ].includes(status);
}

export function isPartnerActive(
  status: PartnerStatus,
): boolean {
  return status === "active";
}

export function isPartnerSuspended(
  status: PartnerStatus,
): boolean {
  return (
    status === "temporarily_suspended" ||
    status === "suspended"
  );
}

export function isPartnerTerminated(
  status: PartnerStatus,
): boolean {
  return status === "terminated";
}

export function canActivatePartner(
  status: PartnerStatus,
): boolean {
  return status === "approved";
}

export function canSuspendPartner(
  status: PartnerStatus,
): boolean {
  return status === "active" || status === "approved";
}

export function canRejectPartner(
  status: PartnerStatus,
): boolean {
  return (
    status === "draft" ||
    status === "pending_review" ||
    status === "under_review"
  );
}

export function canTerminatePartner(
  status: PartnerStatus,
): boolean {
  return (
    status !== "terminated" &&
    status !== "rejected"
  );
}

export function assertPartnerIsApproved(
  partner: PartnerLifecycleRecord,
): void {
  if (!isPartnerApproved(partner.status)) {
    throw new PartnerError(
      "PARTNER_NOT_APPROVED",
      "This partner has not completed the required approval process.",
      {
        details: {
          partnerId: partner.id,
          status: partner.status,
        },
      },
    );
  }
}

export function assertPartnerIsActive(
  partner: PartnerLifecycleRecord,
): void {
  if (partner.status === "terminated") {
    throw new PartnerError(
      "PARTNER_TERMINATED",
      "This partner relationship has been terminated.",
      {
        details: { partnerId: partner.id },
      },
    );
  }

  if (isPartnerSuspended(partner.status)) {
    throw new PartnerError(
      "PARTNER_SUSPENDED",
      "This partner is currently suspended.",
      {
        details: {
          partnerId: partner.id,
          status: partner.status,
        },
      },
    );
  }

  if (partner.status !== "active") {
    throw new PartnerError(
      "PARTNER_NOT_ACTIVE",
      "This partner is not currently active.",
      {
        details: {
          partnerId: partner.id,
          status: partner.status,
        },
      },
    );
  }
}

/* ------------------------------------------------------------------
 * Partner type compatibility
 * ------------------------------------------------------------------ */

const SERVICE_ALLOWED_PARTNER_TYPES: Readonly<
  Record<PartnerServiceType, readonly PartnerType[]>
> = {
  digital_gifts: [
    "merchant",
    "payment_provider",
    "telecommunications_provider",
    "notification_provider",
  ],

  physical_gifts: [
    "merchant",
    "marketplace_supplier",
    "delivery_provider",
    "printing_provider",
    "packaging_provider",
    "procurement_supplier",
  ],

  marketplace: [
    "marketplace_supplier",
    "merchant",
  ],

  gift_redemption: [
    "merchant",
  ],

  procurement: [
    "marketplace_supplier",
    "procurement_supplier",
  ],

  printing: [
    "printing_provider",
  ],

  packaging: [
    "packaging_provider",
  ],

  delivery: [
    "delivery_provider",
  ],

  travel: [
    "travel_provider",
  ],

  mobility: [
    "mobility_provider",
  ],

  payments: [
    "payment_provider",
  ],

  airtime: [
    "telecommunications_provider",
  ],

  data: [
    "telecommunications_provider",
  ],

  notifications: [
    "notification_provider",
  ],
};

export function isPartnerTypeCompatibleWithService(
  partnerType: PartnerType,
  serviceType: PartnerServiceType,
): boolean {
  return SERVICE_ALLOWED_PARTNER_TYPES[serviceType].includes(
    partnerType,
  );
}

/* ------------------------------------------------------------------
 * Country and service compatibility
 * ------------------------------------------------------------------ */

export function normalizePartnerCountryCode(
  value: string,
): string {
  return value.trim().toUpperCase();
}

export function isValidPartnerCountryCode(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    /^[A-Z]{2}$/.test(value.trim().toUpperCase())
  );
}

export function partnerSupportsCountry(
  partner: PartnerLifecycleRecord,
  countryCode: string,
): boolean {
  if (!isValidPartnerCountryCode(countryCode)) {
    return false;
  }

  const normalized = normalizePartnerCountryCode(countryCode);

  return partner.countryCodes.some(
    (code) => normalizePartnerCountryCode(code) === normalized,
  );
}

export function partnerSupportsCapability(
  partner: PartnerLifecycleRecord,
  capability: PartnerCapability,
): boolean {
  return partner.capabilities.includes(capability);
}

export function partnerSupportsAllCapabilities(
  partner: PartnerLifecycleRecord,
  required: readonly PartnerCapability[],
): boolean {
  return required.every((capability) =>
    partnerSupportsCapability(partner, capability)
  );
}

export function getPartnerServiceConfiguration(
  partner: PartnerLifecycleRecord,
  serviceType: PartnerServiceType,
): PartnerServiceConfiguration | null {
  return (
    partner.services.find(
      (service) => service.serviceType === serviceType,
    ) ?? null
  );
}

export function isPartnerServiceEnabled(
  partner: PartnerLifecycleRecord,
  serviceType: PartnerServiceType,
  countryCode: string,
): boolean {
  const service = getPartnerServiceConfiguration(
    partner,
    serviceType,
  );

  if (!service || !service.enabled) {
    return false;
  }

  if (!isValidPartnerCountryCode(countryCode)) {
    return false;
  }

  const normalized = normalizePartnerCountryCode(countryCode);

  return service.countryCodes.some(
    (code) => normalizePartnerCountryCode(code) === normalized,
  );
}

export function isPartnerServiceCapabilityAvailable(
  partner: PartnerLifecycleRecord,
  serviceType: PartnerServiceType,
  capability: PartnerCapability,
): boolean {
  const service = getPartnerServiceConfiguration(
    partner,
    serviceType,
  );

  return (
    service !== null &&
    service.enabled &&
    service.capabilities.includes(capability) &&
    partner.capabilities.includes(capability)
  );
}

/* ------------------------------------------------------------------
 * Partner integration and settlement checks
 * ------------------------------------------------------------------ */

export function isPartnerIntegrationAvailable(
  status: PartnerIntegrationStatus,
): boolean {
  return status === "connected";
}

export function assertPartnerIntegrationAvailable(
  partner: PartnerLifecycleRecord,
): void {
  if (!isPartnerIntegrationAvailable(partner.integrationStatus)) {
    throw new PartnerError(
      "PARTNER_INTEGRATION_UNAVAILABLE",
      "The partner's integration is not currently available.",
      {
        details: {
          partnerId: partner.id,
          integrationStatus: partner.integrationStatus,
        },
      },
    );
  }
}

export function isPartnerSettlementAvailable(
  status: PartnerSettlementStatus,
): boolean {
  return status === "active";
}

export function assertPartnerSettlementAvailable(
  partner: PartnerLifecycleRecord,
): void {
  if (!isPartnerSettlementAvailable(partner.settlementStatus)) {
    throw new PartnerError(
      "PARTNER_SETTLEMENT_UNAVAILABLE",
      "The partner's settlement arrangement is not active.",
      {
        details: {
          partnerId: partner.id,
          settlementStatus: partner.settlementStatus,
        },
      },
    );
  }
}

/* ------------------------------------------------------------------
 * Complete partner eligibility evaluation
 * ------------------------------------------------------------------ */

export function evaluatePartnerEligibility(
  request: PartnerEligibilityRequest,
): PartnerEligibilityResult {
  const {
    partner,
    serviceType,
    countryCode,
    requiredCapabilities = [],
    requireIntegration = false,
    requireSettlement = false,
  } = request;

  const reasons: string[] = [];

  if (partner.status !== "active") {
    reasons.push("Partner is not active.");
  }

  if (
    !isPartnerTypeCompatibleWithService(
      partner.type,
      serviceType,
    )
  ) {
    reasons.push(
      "Partner type is not compatible with the requested service.",
    );
  }

  if (!partnerSupportsCountry(partner, countryCode)) {
    reasons.push(
      "Partner does not support the requested country.",
    );
  }

  if (
    !isPartnerServiceEnabled(
      partner,
      serviceType,
      countryCode,
    )
  ) {
    reasons.push(
      "The requested service is not enabled for this country.",
    );
  }

  for (const capability of requiredCapabilities) {
    if (!partnerSupportsCapability(partner, capability)) {
      reasons.push(
        `Partner is missing required capability: ${capability}.`,
      );
    } else if (
      !isPartnerServiceCapabilityAvailable(
        partner,
        serviceType,
        capability,
      )
    ) {
      reasons.push(
        `Capability ${capability} is not enabled for the requested service.`,
      );
    }
  }

  if (
    requireIntegration &&
    !isPartnerIntegrationAvailable(partner.integrationStatus)
  ) {
    reasons.push("Partner integration is not connected.");
  }

  if (
    requireSettlement &&
    !isPartnerSettlementAvailable(partner.settlementStatus)
  ) {
    reasons.push("Partner settlement is not active.");
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    partnerId: partner.id,
    serviceType,
    countryCode: normalizePartnerCountryCode(countryCode),
  };
}

export function assertPartnerEligible(
  request: PartnerEligibilityRequest,
): void {
  const result = evaluatePartnerEligibility(request);

  if (!result.eligible) {
    throw new PartnerError(
      "PARTNER_NOT_ACTIVE",
      "The partner is not eligible for the requested service.",
      {
        details: {
          partnerId: result.partnerId,
          serviceType: result.serviceType,
          countryCode: result.countryCode,
          reasons: result.reasons,
        },
      },
    );
  }
}

/* ------------------------------------------------------------------
 * External reference validation
 * ------------------------------------------------------------------ */

export function normalizePartnerReference(
  value: string,
): string {
  return value.trim();
}

export function isValidPartnerReference(
  value: unknown,
  maxLength = 200,
): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= maxLength &&
    !/[\u0000-\u001F\u007F]/.test(value)
  );
}

export function validatePartnerExternalReference(
  reference: PartnerExternalReference,
): void {
  if (
    !isValidPartnerReference(reference.partnerId, 100) ||
    !isValidPartnerReference(reference.externalId, 200) ||
    !isValidPartnerReference(reference.referenceType, 80)
  ) {
    throw new PartnerError(
      "INVALID_PARTNER_REFERENCE",
      "The partner external reference is invalid.",
    );
  }
}

export function validatePartnerWebhookReference(
  reference: PartnerWebhookReference,
): void {
  if (
    !isValidPartnerReference(reference.partnerId, 100) ||
    !isValidPartnerReference(reference.eventId, 200) ||
    !isValidPartnerReference(reference.eventType, 120) ||
    !isValidPartnerReference(reference.externalReference, 200)
  ) {
    throw new PartnerError(
      "INVALID_PARTNER_WEBHOOK",
      "The partner webhook reference contains invalid fields.",
    );
  }

  if (
    !reference.occurredAt ||
    Number.isNaN(Date.parse(reference.occurredAt))
  ) {
    throw new PartnerError(
      "INVALID_PARTNER_TIMESTAMP",
      "The partner webhook timestamp is invalid.",
    );
  }
}

/* ------------------------------------------------------------------
 * Safe partner metadata
 * ------------------------------------------------------------------ */

const SENSITIVE_METADATA_KEYS = new Set([
  "password",
  "secret",
  "token",
  "access_token",
  "refresh_token",
  "api_key",
  "apikey",
  "authorization",
  "signature",
  "private_key",
  "client_secret",
  "webhook_secret",
  "pin",
  "otp",
  "cvv",
  "card_number",
  "account_number",
  "bank_account",
]);

const REDACTED_VALUE = "[REDACTED]";

export interface PartnerMetadataOptions {
  maxDepth?: number;
  maxEntries?: number;
  maxStringLength?: number;
}

function sanitizeMetadataValue(
  value: unknown,
  depth: number,
  options: Required<PartnerMetadataOptions>,
  counter: { entries: number },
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
        sanitizeMetadataValue(
          item,
          depth + 1,
          options,
          counter,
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

    const normalizedKey = key.toLowerCase().replace(/[-\s]/g, "_");

    if (SENSITIVE_METADATA_KEYS.has(normalizedKey)) {
      output[key] = REDACTED_VALUE;
      continue;
    }

    const sanitized = sanitizeMetadataValue(
      item,
      depth + 1,
      options,
      counter,
    );

    if (sanitized !== undefined) {
      output[key] = sanitized;
    }
  }

  return output;
}

export function sanitizePartnerMetadata(
  metadata: unknown,
  options: PartnerMetadataOptions = {},
): Record<string, unknown> {
  if (
    metadata === null ||
    typeof metadata !== "object" ||
    Array.isArray(metadata)
  ) {
    throw new PartnerError(
      "INVALID_PARTNER_METADATA",
      "Partner metadata must be a plain object.",
    );
  }

  const normalizedOptions: Required<PartnerMetadataOptions> = {
    maxDepth: options.maxDepth ?? 5,
    maxEntries: options.maxEntries ?? 200,
    maxStringLength: options.maxStringLength ?? 2000,
  };

  if (
    !Number.isInteger(normalizedOptions.maxDepth) ||
    normalizedOptions.maxDepth < 1 ||
    normalizedOptions.maxDepth > 10 ||
    !Number.isInteger(normalizedOptions.maxEntries) ||
    normalizedOptions.maxEntries < 1 ||
    normalizedOptions.maxEntries > 1000 ||
    !Number.isInteger(normalizedOptions.maxStringLength) ||
    normalizedOptions.maxStringLength < 1 ||
    normalizedOptions.maxStringLength > 10000
  ) {
    throw new PartnerError(
      "INVALID_PARTNER_METADATA",
      "The partner metadata sanitization limits are invalid.",
    );
  }

  const result = sanitizeMetadataValue(
    metadata,
    0,
    normalizedOptions,
    { entries: 0 },
  );

  if (
    result === null ||
    typeof result !== "object" ||
    Array.isArray(result)
  ) {
    throw new PartnerError(
      "INVALID_PARTNER_METADATA",
      "Partner metadata could not be sanitized.",
    );
  }

  return result as Record<string, unknown>;
}

/* ------------------------------------------------------------------
 * Error recognition
 * ------------------------------------------------------------------ */

export function getPartnerError(
  error: unknown,
): PartnerError | null {
  if (error instanceof PartnerError) {
    return error;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "PartnerError" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error as PartnerError;
  }

  return null;
}

export function isPartnerError(
  error: unknown,
): error is PartnerError {
  return getPartnerError(error) !== null;
}
