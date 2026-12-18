
/**
 * Rewario — Shared Digital Gift Lifecycle
 *
 * File:
 * supabase/functions/_shared/gift-lifecycle.ts
 *
 * Responsibilities:
 * - Define digital gift lifecycle states.
 * - Validate permitted status transitions.
 * - Identify terminal gift states.
 * - Define lifecycle event types.
 * - Validate gift redemption amounts.
 * - Distinguish delivery, opening and redemption.
 *
 * This module does not update database records or process payments.
 */

import {
  compareMoney,
  isPositiveMoney,
  type Money,
} from "./money.ts";

export const GIFT_STATUSES = [
  "draft",
  "payment_pending",
  "paid",
  "activated",
  "scheduled",
  "delivered",
  "opened",
  "partially_redeemed",
  "redeemed",
  "expired",
  "cancelled",
  "refund_pending",
  "refunded",
  "suspended",
] as const;

export type GiftStatus = (typeof GIFT_STATUSES)[number];

export const GIFT_EVENTS = [
  "created",
  "payment_initiated",
  "payment_confirmed",
  "payment_failed",
  "activated",
  "scheduled",
  "delivery_attempted",
  "delivered",
  "opened",
  "reveal_verified",
  "redemption_initiated",
  "partially_redeemed",
  "fully_redeemed",
  "expired",
  "cancellation_requested",
  "cancelled",
  "refund_requested",
  "refunded",
  "suspended",
  "reinstated",
] as const;

export type GiftEvent = (typeof GIFT_EVENTS)[number];

export interface GiftLifecycleRecord {
  id: string;
  status: GiftStatus;
  createdAt: string;
  updatedAt: string;
  paidAt?: string;
  activatedAt?: string;
  scheduledAt?: string;
  deliveredAt?: string;
  openedAt?: string;
  redeemedAt?: string;
  expiresAt?: string;
  cancelledAt?: string;
  refundedAt?: string;
}

export interface GiftLifecycleTransition {
  from: GiftStatus;
  to: GiftStatus;
  event: GiftEvent;
}

export interface GiftRedemptionAmounts {
  originalValue: Money;
  previouslyRedeemed: Money;
  requestedRedemption: Money;
}

export class GiftLifecycleError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(
    message: string,
    code = "GIFT_LIFECYCLE_ERROR",
    status = 409,
  ) {
    super(message);
    this.name = "GiftLifecycleError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Authoritative transition map for ordinary gift operations.
 *
 * Refunds, cancellations, expiry and reinstatement require
 * separate authorization and business-rule checks.
 */
const ALLOWED_TRANSITIONS:
  Record<GiftStatus, readonly GiftStatus[]> = {
    draft: ["payment_pending", "cancelled"],

    payment_pending: ["paid", "cancelled"],

    paid: ["activated", "refund_pending", "cancelled"],

    activated: [
      "scheduled",
      "delivered",
      "expired",
      "refund_pending",
      "suspended",
    ],

    scheduled: [
      "delivered",
      "cancelled",
      "expired",
      "suspended",
    ],

    delivered: [
      "opened",
      "expired",
      "refund_pending",
      "suspended",
    ],

    opened: [
      "partially_redeemed",
      "redeemed",
      "expired",
      "refund_pending",
      "suspended",
    ],

    partially_redeemed: [
      "partially_redeemed",
      "redeemed",
      "expired",
      "suspended",
    ],

    redeemed: [],

    expired: ["refund_pending"],

    cancelled: ["refund_pending"],

    refund_pending: ["refunded"],

    refunded: [],

    suspended: [
      "activated",
      "scheduled",
      "delivered",
      "opened",
      "partially_redeemed",
      "refund_pending",
      "cancelled",
    ],
  };

const TERMINAL_GIFT_STATUSES: readonly GiftStatus[] = [
  "redeemed",
  "refunded",
  "cancelled",
  "expired",
];

/**
 * Checks whether a status is recognized.
 */
export function isGiftStatus(value: unknown): value is GiftStatus {
  return typeof value === "string" &&
    (GIFT_STATUSES as readonly string[]).includes(value);
}

/**
 * Checks whether an event is recognized.
 */
export function isGiftEvent(value: unknown): value is GiftEvent {
  return typeof value === "string" &&
    (GIFT_EVENTS as readonly string[]).includes(value);
}

/**
 * Returns permitted next statuses.
 */
export function getAllowedGiftTransitions(
  status: GiftStatus,
): readonly GiftStatus[] {
  return ALLOWED_TRANSITIONS[status];
}

/**
 * Determines whether a transition is allowed.
 */
export function canTransitionGift(
  currentStatus: GiftStatus,
  nextStatus: GiftStatus,
): boolean {
  return ALLOWED_TRANSITIONS[currentStatus].includes(nextStatus);
}

/**
 * Requires a permitted transition.
 */
export function assertGiftTransition(
  currentStatus: GiftStatus,
  nextStatus: GiftStatus,
): GiftLifecycleTransition {
  if (!canTransitionGift(currentStatus, nextStatus)) {
    throw new GiftLifecycleError(
      `Gift cannot transition from ${currentStatus} to ${nextStatus}.`,
      "INVALID_GIFT_TRANSITION",
    );
  }

  return {
    from: currentStatus,
    to: nextStatus,
    event: getTransitionEvent(currentStatus, nextStatus),
  };
}

/**
 * Resolves the lifecycle event associated with a transition.
 */
export function getTransitionEvent(
  from: GiftStatus,
  to: GiftStatus,
): GiftEvent {
  const mapping: Partial<Record<string, GiftEvent>> = {
    "draft:payment_pending": "payment_initiated",
    "payment_pending:paid": "payment_confirmed",
    "payment_pending:cancelled": "cancelled",
    "paid:activated": "activated",
    "activated:scheduled": "scheduled",
    "activated:delivered": "delivered",
    "scheduled:delivered": "delivered",
    "delivered:opened": "opened",
    "opened:partially_redeemed": "partially_redeemed",
    "opened:redeemed": "fully_redeemed",
    "partially_redeemed:partially_redeemed": "partially_redeemed",
    "partially_redeemed:redeemed": "fully_redeemed",
    "activated:expired": "expired",
    "scheduled:expired": "expired",
    "delivered:expired": "expired",
    "opened:expired": "expired",
    "partially_redeemed:expired": "expired",
    "paid:refund_pending": "refund_requested",
    "activated:refund_pending": "refund_requested",
    "delivered:refund_pending": "refund_requested",
    "opened:refund_pending": "refund_requested",
    "expired:refund_pending": "refund_requested",
    "cancelled:refund_pending": "refund_requested",
    "refund_pending:refunded": "refunded",
    "activated:suspended": "suspended",
    "scheduled:suspended": "suspended",
    "delivered:suspended": "suspended",
    "opened:suspended": "suspended",
    "partially_redeemed:suspended": "suspended",
    "suspended:activated": "reinstated",
    "suspended:scheduled": "reinstated",
    "suspended:delivered": "reinstated",
    "suspended:opened": "reinstated",
    "suspended:partially_redeemed": "reinstated",
    "suspended:refund_pending": "refund_requested",
    "suspended:cancelled": "cancelled",
    "draft:cancelled": "cancelled",
    "paid:cancelled": "cancelled",
    "scheduled:cancelled": "cancelled",
  };

  const event = mapping[`${from}:${to}`];

  if (!event) {
    throw new GiftLifecycleError(
      "No lifecycle event is defined for this transition.",
      "UNKNOWN_GIFT_TRANSITION_EVENT",
    );
  }

  return event;
}

/**
 * Determines whether a gift has reached a terminal status.
 */
export function isTerminalGiftStatus(
  status: GiftStatus,
): boolean {
  return TERMINAL_GIFT_STATUSES.includes(status);
}

/**
 * Determines whether a gift can be opened.
 */
export function canOpenGift(status: GiftStatus): boolean {
  return status === "delivered";
}

/**
 * Determines whether a gift can be redeemed.
 *
 * The recipient must separately pass the gift's redemption
 * secret verification and all applicable authorization checks.
 */
export function canRedeemGift(status: GiftStatus): boolean {
  return status === "opened" ||
    status === "partially_redeemed";
}

/**
 * Determines whether a gift has been delivered.
 */
export function isGiftDelivered(status: GiftStatus): boolean {
  return [
    "delivered",
    "opened",
    "partially_redeemed",
    "redeemed",
  ].includes(status);
}

/**
 * Determines whether a gift has been opened.
 */
export function isGiftOpened(status: GiftStatus): boolean {
  return [
    "opened",
    "partially_redeemed",
    "redeemed",
  ].includes(status);
}

/**
 * Determines whether a gift has any successful redemption.
 */
export function hasGiftBeenRedeemed(status: GiftStatus): boolean {
  return status === "partially_redeemed" ||
    status === "redeemed";
}

/**
 * Validates a gift redemption amount.
 *
 * All monetary comparisons use the Money abstraction.
 * Floating-point arithmetic is not used.
 */
export function validateGiftRedemption(
  amounts: GiftRedemptionAmounts,
): Money {
  if (
    amounts.originalValue.currency !==
      amounts.previouslyRedeemed.currency ||
    amounts.originalValue.currency !==
      amounts.requestedRedemption.currency
  ) {
    throw new GiftLifecycleError(
      "Gift redemption currencies do not match.",
      "GIFT_CURRENCY_MISMATCH",
    );
  }

  if (!isPositiveMoney(amounts.originalValue)) {
    throw new GiftLifecycleError(
      "Original gift value must be positive.",
      "INVALID_GIFT_VALUE",
    );
  }

  if (
    compareMoney(
      amounts.previouslyRedeemed,
      amounts.originalValue,
    ) > 0
  ) {
    throw new GiftLifecycleError(
      "Previously redeemed value exceeds the original gift value.",
      "INVALID_REDEMPTION_BALANCE",
    );
  }

  if (!isPositiveMoney(amounts.requestedRedemption)) {
    throw new GiftLifecycleError(
      "Redemption amount must be positive.",
      "INVALID_REDEMPTION_AMOUNT",
    );
  }

  const remainingMinorUnits =
    amounts.originalValue.amountMinor -
    amounts.previouslyRedeemed.amountMinor;

  const requested = amounts.requestedRedemption;

  if (requested.amountMinor > remainingMinorUnits) {
    throw new GiftLifecycleError(
      "Redemption amount exceeds the remaining gift value.",
      "INSUFFICIENT_GIFT_BALANCE",
    );
  }

  return {
    currency: requested.currency,
    amountMinor: requested.amountMinor,
  };
}

/**
 * Calculates the remaining gift balance.
 */
export function calculateGiftRemainingValue(
  originalValue: Money,
  previouslyRedeemed: Money,
): Money {
  if (originalValue.currency !== previouslyRedeemed.currency) {
    throw new GiftLifecycleError(
      "Gift balance currencies do not match.",
      "GIFT_CURRENCY_MISMATCH",
    );
  }

  if (
    compareMoney(previouslyRedeemed, originalValue) > 0
  ) {
    throw new GiftLifecycleError(
      "Redeemed value exceeds original gift value.",
      "INVALID_REDEMPTION_BALANCE",
    );
  }

  return {
    currency: originalValue.currency,
    amountMinor:
      originalValue.amountMinor -
      previouslyRedeemed.amountMinor,
  };
}

/**
 * Resolves the next gift status after a successful redemption.
 */
export function getGiftStatusAfterRedemption(
  originalValue: Money,
  previouslyRedeemed: Money,
  currentRedemption: Money,
): GiftStatus {
  validateGiftRedemption({
    originalValue,
    previouslyRedeemed,
    requestedRedemption: currentRedemption,
  });

  const totalRedeemed =
    previouslyRedeemed.amountMinor +
    currentRedemption.amountMinor;

  return totalRedeemed === originalValue.amountMinor
    ? "redeemed"
    : "partially_redeemed";
}

/**
 * Determines whether a gift has expired.
 */
export function isGiftExpired(
  expiresAt: string | undefined,
  now = new Date(),
): boolean {
  if (!expiresAt) return false;

  const expiry = Date.parse(expiresAt);

  if (!Number.isFinite(expiry)) {
    throw new GiftLifecycleError(
      "Invalid gift expiry date.",
      "INVALID_GIFT_EXPIRY",
    );
  }

  return expiry <= now.getTime();
}

/**
 * Identifies gift lifecycle errors.
 */
export function isGiftLifecycleError(
  error: unknown,
): error is GiftLifecycleError {
  return error instanceof GiftLifecycleError;
}
