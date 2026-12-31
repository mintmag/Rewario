
/**
 * Rewario — Shared Notification Infrastructure
 *
 * File:
 * supabase/functions/_shared/notifications.ts
 *
 * Responsibilities:
 * - Define supported notification channels.
 * - Define notification delivery and acknowledgement states.
 * - Normalize notification preferences.
 * - Select eligible notification channels.
 * - Validate notification destinations.
 * - Define retry and expiry policies.
 * - Provide safe notification status helpers.
 *
 * This module does not send messages or call external providers.
 */

export const NOTIFICATION_CHANNELS = [
  "whatsapp",
  "sms",
  "email",
  "in_app",
  "push",
  "voice_call",
] as const;

export type NotificationChannel =
  (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_CATEGORIES = [
  "gift",
  "surprise",
  "payment",
  "redemption",
  "delivery",
  "marketplace",
  "partner_service",
  "gift_circle",
  "corporate",
  "security",
  "account",
  "support",
  "system",
  "marketing",
] as const;

export type NotificationCategory =
  (typeof NOTIFICATION_CATEGORIES)[number];

export type NotificationDeliveryStatus =
  | "pending"
  | "queued"
  | "processing"
  | "sent"
  | "delivered"
  | "failed"
  | "undeliverable"
  | "cancelled"
  | "expired";

export type NotificationEngagementStatus =
  | "not_applicable"
  | "unknown"
  | "unread"
  | "read"
  | "replied"
  | "acknowledged"
  | "declined";

export type NotificationPriority =
  | "low"
  | "normal"
  | "high"
  | "urgent";

export interface NotificationDestination {
  channel: NotificationChannel;
  address: string;
  countryCode?: string;
}

export interface NotificationPreference {
  channel: NotificationChannel;
  enabled: boolean;
  categories?: NotificationCategory[];
}

export interface NotificationPreferences {
  channels: NotificationPreference[];
  marketingEnabled: boolean;
  voiceCallEnabled: boolean;
  quietHours?: {
    enabled: boolean;
    start: string;
    end: string;
    timezone: string;
  };
}

export interface NotificationRequest {
  recipientId?: string;
  category: NotificationCategory;
  channel: NotificationChannel;
  destination: string;
  templateKey: string;
  locale?: string;
  priority?: NotificationPriority;
  scheduledAt?: string;
  expiresAt?: string;
  metadata?: Record<string, unknown>;
}

export interface NotificationDeliveryRecord {
  id: string;
  recipientId?: string;
  category: NotificationCategory;
  channel: NotificationChannel;
  status: NotificationDeliveryStatus;
  engagementStatus: NotificationEngagementStatus;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  repliedAt?: string;
  acknowledgedAt?: string;
  failedAt?: string;
  expiresAt?: string;
  providerReference?: string;
  lastErrorCode?: string;
}

export interface NotificationRetryPolicy {
  maxAttempts: number;
  initialDelaySeconds: number;
  maximumDelaySeconds: number;
  multiplier: number;
}

export interface NotificationChannelSelection {
  selected: NotificationChannel[];
  excluded: Array<{
    channel: NotificationChannel;
    reason: string;
  }>;
}

export class NotificationError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code = "NOTIFICATION_ERROR",
    status = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "NotificationError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const DEFAULT_NOTIFICATION_RETRY_POLICY:
  NotificationRetryPolicy = {
    maxAttempts: 4,
    initialDelaySeconds: 30,
    maximumDelaySeconds: 1800,
    multiplier: 2,
  };

const VALID_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidDate(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

export function isNotificationChannel(
  value: unknown,
): value is NotificationChannel {
  return typeof value === "string" &&
    (NOTIFICATION_CHANNELS as readonly string[]).includes(value);
}

export function isNotificationCategory(
  value: unknown,
): value is NotificationCategory {
  return typeof value === "string" &&
    (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

export function isNotificationDeliveryStatus(
  value: unknown,
): value is NotificationDeliveryStatus {
  const statuses: readonly string[] = [
    "pending",
    "queued",
    "processing",
    "sent",
    "delivered",
    "failed",
    "undeliverable",
    "cancelled",
    "expired",
  ];

  return typeof value === "string" && statuses.includes(value);
}

export function isNotificationEngagementStatus(
  value: unknown,
): value is NotificationEngagementStatus {
  const statuses: readonly string[] = [
    "not_applicable",
    "unknown",
    "unread",
    "read",
    "replied",
    "acknowledged",
    "declined",
  ];

  return typeof value === "string" && statuses.includes(value);
}

/**
 * Creates default notification preferences.
 *
 * Actual user consent and stored preferences must be loaded
 * from the database by the calling service.
 */
export function createDefaultNotificationPreferences():
  NotificationPreferences {
  return {
    channels: NOTIFICATION_CHANNELS.map((channel) => ({
      channel,
      enabled: channel !== "voice_call",
    })),
    marketingEnabled: false,
    voiceCallEnabled: false,
  };
}

/**
 * Validates notification preference data.
 */
export function validateNotificationPreferences(
  preferences: NotificationPreferences,
): void {
  if (!Array.isArray(preferences.channels)) {
    throw new NotificationError(
      "Notification channels must be an array.",
      "INVALID_NOTIFICATION_PREFERENCES",
    );
  }

  for (const preference of preferences.channels) {
    if (!isNotificationChannel(preference.channel)) {
      throw new NotificationError(
        "An unsupported notification channel was supplied.",
        "INVALID_NOTIFICATION_CHANNEL",
      );
    }

    if (typeof preference.enabled !== "boolean") {
      throw new NotificationError(
        "Channel enabled status must be boolean.",
        "INVALID_NOTIFICATION_PREFERENCES",
      );
    }

    if (
      preference.categories &&
      (!Array.isArray(preference.categories) ||
        preference.categories.some(
          (category) => !isNotificationCategory(category),
        ))
    ) {
      throw new NotificationError(
        "Invalid notification categories were supplied.",
        "INVALID_NOTIFICATION_PREFERENCES",
      );
    }
  }

  if (typeof preferences.marketingEnabled !== "boolean") {
    throw new NotificationError(
      "Marketing preference must be boolean.",
      "INVALID_NOTIFICATION_PREFERENCES",
    );
  }

  if (typeof preferences.voiceCallEnabled !== "boolean") {
    throw new NotificationError(
      "Voice call preference must be boolean.",
      "INVALID_NOTIFICATION_PREFERENCES",
    );
  }

  if (preferences.quietHours?.enabled) {
    const quietHours = preferences.quietHours;

    if (
      !VALID_TIME_PATTERN.test(quietHours.start) ||
      !VALID_TIME_PATTERN.test(quietHours.end) ||
      !isNonEmptyString(quietHours.timezone)
    ) {
      throw new NotificationError(
        "Invalid quiet-hours configuration.",
        "INVALID_QUIET_HOURS",
      );
    }
  }
}

/**
 * Determines whether a channel is permitted by preferences.
 *
 * Marketing requires explicit marketing consent.
 * Voice calls require explicit voice-call permission.
 */
export function isNotificationChannelEnabled(
  preferences: NotificationPreferences,
  channel: NotificationChannel,
  category: NotificationCategory,
): boolean {
  validateNotificationPreferences(preferences);

  if (category === "marketing" && !preferences.marketingEnabled) {
    return false;
  }

  if (channel === "voice_call" && !preferences.voiceCallEnabled) {
    return false;
  }

  const preference = preferences.channels.find(
    (item) => item.channel === channel,
  );

  if (!preference || !preference.enabled) {
    return false;
  }

  if (
    preference.categories &&
    !preference.categories.includes(category)
  ) {
    return false;
  }

  return true;
}

/**
 * Selects eligible notification channels in the requested order.
 */
export function selectNotificationChannels(
  preferences: NotificationPreferences,
  category: NotificationCategory,
  requestedChannels: NotificationChannel[],
): NotificationChannelSelection {
  const selected: NotificationChannel[] = [];
  const excluded: NotificationChannelSelection["excluded"] = [];

  for (const channel of requestedChannels) {
    if (!isNotificationChannel(channel)) {
      continue;
    }

    if (
      isNotificationChannelEnabled(
        preferences,
        channel,
        category,
      )
    ) {
      if (!selected.includes(channel)) {
        selected.push(channel);
      }
    } else {
      excluded.push({
        channel,
        reason: "Channel is disabled or not permitted by preferences.",
      });
    }
  }

  return { selected, excluded };
}

/**
 * Validates a destination according to its channel.
 *
 * This is format validation, not proof that the destination
 * belongs to the intended recipient.
 */
export function validateNotificationDestination(
  channel: NotificationChannel,
  destination: string,
): boolean {
  if (!isNonEmptyString(destination)) {
    return false;
  }

  const value = destination.trim();

  switch (channel) {
    case "whatsapp":
    case "sms":
    case "voice_call":
      return /^\+[1-9]\d{7,14}$/.test(value);

    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

    case "push":
      return value.length >= 16 && value.length <= 4096;

    case "in_app":
      return value.length >= 1 && value.length <= 255;

    default:
      return false;
  }
}

/**
 * Validates a notification request before processing.
 */
export function validateNotificationRequest(
  request: NotificationRequest,
): void {
  if (!isNotificationCategory(request.category)) {
    throw new NotificationError(
      "Unsupported notification category.",
      "INVALID_NOTIFICATION_CATEGORY",
    );
  }

  if (!isNotificationChannel(request.channel)) {
    throw new NotificationError(
      "Unsupported notification channel.",
      "INVALID_NOTIFICATION_CHANNEL",
    );
  }

  if (
    !validateNotificationDestination(
      request.channel,
      request.destination,
    )
  ) {
    throw new NotificationError(
      "Invalid notification destination.",
      "INVALID_NOTIFICATION_DESTINATION",
    );
  }

  if (!isNonEmptyString(request.templateKey)) {
    throw new NotificationError(
      "A notification template key is required.",
      "MISSING_NOTIFICATION_TEMPLATE",
    );
  }

  if (
    request.scheduledAt &&
    !isValidDate(request.scheduledAt)
  ) {
    throw new NotificationError(
      "Invalid notification scheduled date.",
      "INVALID_SCHEDULED_DATE",
    );
  }

  if (request.expiresAt && !isValidDate(request.expiresAt)) {
    throw new NotificationError(
      "Invalid notification expiry date.",
      "INVALID_EXPIRY_DATE",
    );
  }

  if (
    request.scheduledAt &&
    request.expiresAt &&
    Date.parse(request.expiresAt) <= Date.parse(request.scheduledAt)
  ) {
    throw new NotificationError(
      "Notification expiry must be later than its scheduled time.",
      "INVALID_NOTIFICATION_EXPIRY",
    );
  }
}

/**
 * Calculates retry delay using exponential backoff.
 */
export function calculateNotificationRetryDelay(
  attempt: number,
  policy: NotificationRetryPolicy =
    DEFAULT_NOTIFICATION_RETRY_POLICY,
): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new NotificationError(
      "Retry attempt must be a positive integer.",
      "INVALID_RETRY_ATTEMPT",
    );
  }

  if (
    !Number.isInteger(policy.maxAttempts) ||
    policy.maxAttempts < 1 ||
    !Number.isFinite(policy.initialDelaySeconds) ||
    policy.initialDelaySeconds < 0 ||
    !Number.isFinite(policy.maximumDelaySeconds) ||
    policy.maximumDelaySeconds < 0 ||
    !Number.isFinite(policy.multiplier) ||
    policy.multiplier < 1
  ) {
    throw new NotificationError(
      "Invalid notification retry policy.",
      "INVALID_RETRY_POLICY",
    );
  }

  const delay = policy.initialDelaySeconds *
    Math.pow(policy.multiplier, attempt - 1);

  return Math.min(
    Math.floor(delay),
    Math.floor(policy.maximumDelaySeconds),
  );
}

/**
 * Determines whether another delivery attempt is permitted.
 */
export function canRetryNotification(
  record: NotificationDeliveryRecord,
  policy: NotificationRetryPolicy =
    DEFAULT_NOTIFICATION_RETRY_POLICY,
  now = new Date(),
): boolean {
  if (record.status === "delivered") return false;
  if (record.status === "cancelled") return false;
  if (record.status === "undeliverable") return false;
  if (record.status === "expired") return false;

  if (record.attempts >= policy.maxAttempts) {
    return false;
  }

  if (record.expiresAt) {
    const expiry = Date.parse(record.expiresAt);

    if (!Number.isFinite(expiry) || expiry <= now.getTime()) {
      return false;
    }
  }

  return record.status === "failed" ||
    record.status === "pending" ||
    record.status === "queued";
}

/**
 * Determines whether the notification has been delivered.
 */
export function isNotificationDelivered(
  record: NotificationDeliveryRecord,
): boolean {
  return record.status === "delivered";
}

/**
 * Determines whether the recipient has engaged with a notification.
 *
 * Delivery alone never counts as acknowledgement.
 */
export function hasRecipientEngaged(
  record: NotificationDeliveryRecord,
): boolean {
  return [
    "read",
    "replied",
    "acknowledged",
    "declined",
  ].includes(record.engagementStatus);
}

/**
 * Determines whether the recipient has explicitly acknowledged.
 */
export function isNotificationAcknowledged(
  record: NotificationDeliveryRecord,
): boolean {
  return record.engagementStatus === "acknowledged";
}

/**
 * Determines whether the notification has reached a terminal
 * delivery state.
 */
export function isNotificationTerminal(
  status: NotificationDeliveryStatus,
): boolean {
  return [
    "delivered",
    "undeliverable",
    "cancelled",
    "expired",
  ].includes(status);
}

/**
 * Returns whether a notification has expired.
 */
export function isNotificationExpired(
  expiresAt: string | undefined,
  now = new Date(),
): boolean {
  if (!expiresAt) return false;

  const expiry = Date.parse(expiresAt);

  if (!Number.isFinite(expiry)) {
    throw new NotificationError(
      "Invalid notification expiry date.",
      "INVALID_EXPIRY_DATE",
    );
  }

  return expiry <= now.getTime();
}

/**
 * Classifies notification delivery failures.
 */
export function classifyNotificationFailure(
  errorCode: string,
): "retryable" | "permanent" | "unknown" {
  const code = errorCode.trim().toUpperCase();

  const permanentCodes = [
    "INVALID_DESTINATION",
    "RECIPIENT_BLOCKED",
    "RECIPIENT_UNSUBSCRIBED",
    "INVALID_TEMPLATE",
    "UNSUPPORTED_CHANNEL",
    "ACCOUNT_DISABLED",
    "CONSENT_REQUIRED",
  ];

  const retryableCodes = [
    "TIMEOUT",
    "RATE_LIMITED",
    "PROVIDER_UNAVAILABLE",
    "NETWORK_ERROR",
    "TEMPORARY_FAILURE",
    "SERVICE_BUSY",
  ];

  if (permanentCodes.includes(code)) return "permanent";
  if (retryableCodes.includes(code)) return "retryable";

  return "unknown";
}

/**
 * Determines whether voice-call escalation may be considered.
 *
 * This function does not initiate a call.
 * Calling must separately enforce consent, local regulations,
 * calling hours, attempt limits, DND and recipient opt-outs.
 */
export function canConsiderVoiceCallEscalation(
  preferences: NotificationPreferences,
  category: NotificationCategory,
  previousEngagement: NotificationEngagementStatus,
): boolean {
  if (!preferences.voiceCallEnabled) return false;

  if (category === "marketing") return false;

  if (
    previousEngagement === "acknowledged" ||
    previousEngagement === "declined"
  ) {
    return false;
  }

  return isNotificationChannelEnabled(
    preferences,
    "voice_call",
    category,
  );
}

/**
 * Safe notification metadata filter.
 *
 * Prevents common secret-bearing fields from being included
 * in ordinary notification metadata.
 */
export function sanitizeNotificationMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!metadata) return {};

  const blockedKeys = new Set([
    "password",
    "secret",
    "pin",
    "otp",
    "token",
    "access_token",
    "refresh_token",
    "authorization",
    "service_role_key",
    "private_key",
    "payment_card_number",
    "cvv",
  ]);

  const safe: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(metadata)) {
    if (blockedKeys.has(key.toLowerCase())) {
      continue;
    }

    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      safe[key] = value;
    }
  }

  return safe;
}

/**
 * Identifies notification errors.
 */
export function isNotificationError(
  error: unknown,
): error is NotificationError {
  return error instanceof NotificationError;
}
