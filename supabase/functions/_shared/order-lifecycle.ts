/**
 * Rewario — Shared Order Lifecycle
 *
 * Defines the allowed lifecycle states and transitions for physical
 * fulfilment orders and other order-based Rewario services.
 *
 * This module is intentionally database-agnostic.
 * It does not:
 * - Create or update database records.
 * - Charge or refund payments.
 * - Reserve inventory or procure products.
 * - Print, package, dispatch, or deliver orders.
 *
 * Those operations belong to their respective service layers.
 */

export const ORDER_STATUSES = [
  "draft",
  "payment_pending",
  "paid",
  "confirmed",
  "procurement_required",
  "procurement_in_progress",
  "stock_confirmed",
  "card_design_pending",
  "card_design_approved",
  "printing",
  "packaging",
  "ready_for_dispatch",
  "dispatch_pending",
  "dispatched",
  "out_for_delivery",
  "delivered",
  "completed",
  "cancellation_pending",
  "cancelled",
  "failed",
  "refund_pending",
  "refund_failed",
  "refunded",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_EVENTS = [
  "order_created",
  "payment_initiated",
  "payment_confirmed",
  "payment_failed",
  "order_confirmed",
  "procurement_requested",
  "procurement_started",
  "stock_confirmed",
  "card_design_requested",
  "card_design_approved",
  "printing_started",
  "printing_completed",
  "packaging_started",
  "packaging_completed",
  "dispatch_requested",
  "dispatch_started",
  "order_dispatched",
  "out_for_delivery",
  "delivery_confirmed",
  "order_completed",
  "cancellation_requested",
  "cancellation_confirmed",
  "order_failed",
  "refund_requested",
  "refund_failed",
  "refund_completed",
] as const;

export type OrderEvent = (typeof ORDER_EVENTS)[number];

export interface OrderLifecycleRecord {
  id: string;
  status: OrderStatus;
  createdAt: string;
  updatedAt: string;
  paidAt?: string | null;
  confirmedAt?: string | null;
  dispatchedAt?: string | null;
  deliveredAt?: string | null;
  completedAt?: string | null;
  cancelledAt?: string | null;
  refundedAt?: string | null;
  expiresAt?: string | null;
}

export interface OrderLifecycleTransition {
  from: OrderStatus;
  to: OrderStatus;
  event: OrderEvent;
  occurredAt: string;
  actorId?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export interface OrderTransitionOptions {
  actorId?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  occurredAt?: string;
}

export class OrderLifecycleError extends Error {
  public readonly code:
    | "INVALID_ORDER_STATUS"
    | "INVALID_ORDER_EVENT"
    | "INVALID_ORDER_TRANSITION"
    | "ORDER_NOT_FOUND"
    | "ORDER_ALREADY_TERMINAL"
    | "ORDER_NOT_PAID"
    | "ORDER_NOT_DELIVERED"
    | "ORDER_EXPIRED"
    | "ORDER_CANCELLATION_NOT_ALLOWED"
    | "INVALID_ORDER_TIMESTAMP";

  public readonly details?: Record<string, unknown>;

  constructor(
    code: OrderLifecycleError["code"],
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "OrderLifecycleError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Allowed normal lifecycle transitions.
 *
 * Special fulfilment paths are supported:
 * - Card-only orders can move directly from confirmed to printing.
 * - Orders that need no procurement can move to stock_confirmed.
 * - Orders that do not need a printed card can skip card-design states.
 * - Orders that do not require physical dispatch can be completed
 *   by their own service workflow where an appropriate transition exists.
 *
 * Refund processing is deliberately separate from normal fulfilment.
 */

export const ALLOWED_ORDER_TRANSITIONS: Readonly<
  Record<OrderStatus, readonly OrderStatus[]>
> = {
  draft: [
    "payment_pending",
    "cancelled",
  ],

  payment_pending: [
    "paid",
    "failed",
    "cancelled",
  ],

  paid: [
    "confirmed",
    "procurement_required",
    "stock_confirmed",
    "card_design_pending",
    "printing",
    "packaging",
    "ready_for_dispatch",
    "dispatch_pending",
    "cancellation_pending",
    "refund_pending",
    "failed",
  ],

  confirmed: [
    "procurement_required",
    "procurement_in_progress",
    "stock_confirmed",
    "card_design_pending",
    "printing",
    "packaging",
    "ready_for_dispatch",
    "dispatch_pending",
    "cancellation_pending",
    "failed",
  ],

  procurement_required: [
    "procurement_in_progress",
    "stock_confirmed",
    "cancellation_pending",
    "failed",
  ],

  procurement_in_progress: [
    "stock_confirmed",
    "cancellation_pending",
    "failed",
  ],

  stock_confirmed: [
    "card_design_pending",
    "card_design_approved",
    "printing",
    "packaging",
    "ready_for_dispatch",
    "dispatch_pending",
    "cancellation_pending",
    "failed",
  ],

  card_design_pending: [
    "card_design_approved",
    "cancellation_pending",
    "failed",
  ],

  card_design_approved: [
    "printing",
    "packaging",
    "ready_for_dispatch",
    "cancellation_pending",
    "failed",
  ],

  printing: [
    "packaging",
    "cancellation_pending",
    "failed",
  ],

  packaging: [
    "ready_for_dispatch",
    "cancellation_pending",
    "failed",
  ],

  ready_for_dispatch: [
    "dispatch_pending",
    "dispatched",
    "cancellation_pending",
    "failed",
  ],

  dispatch_pending: [
    "dispatched",
    "cancellation_pending",
    "failed",
  ],

  dispatched: [
    "out_for_delivery",
    "delivered",
    "failed",
  ],

  out_for_delivery: [
    "delivered",
    "failed",
  ],

  delivered: [
    "completed",
    "refund_pending",
  ],

  completed: [
    "refund_pending",
  ],

  cancellation_pending: [
    "cancelled",
    "refund_pending",
    "failed",
  ],

  cancelled: [
    "refund_pending",
  ],

  failed: [
    "refund_pending",
    "cancelled",
  ],

  refund_pending: [
    "refunded",
    "refund_failed",
  ],

  refund_failed: [
    "refund_pending",
  ],

  refunded: [],
};

/**
 * Maps each valid state transition to its corresponding lifecycle event.
 */

const TRANSITION_EVENTS: Readonly<
  Record<string, OrderEvent>
> = {
  "draft:payment_pending": "payment_initiated",
  "draft:cancelled": "cancellation_confirmed",

  "payment_pending:paid": "payment_confirmed",
  "payment_pending:failed": "payment_failed",
  "payment_pending:cancelled": "cancellation_confirmed",

  "paid:confirmed": "order_confirmed",
  "paid:procurement_required": "procurement_requested",
  "paid:stock_confirmed": "stock_confirmed",
  "paid:card_design_pending": "card_design_requested",
  "paid:printing": "printing_started",
  "paid:packaging": "packaging_started",
  "paid:ready_for_dispatch": "packaging_completed",
  "paid:dispatch_pending": "dispatch_requested",
  "paid:cancellation_pending": "cancellation_requested",
  "paid:refund_pending": "refund_requested",
  "paid:failed": "order_failed",

  "confirmed:procurement_required": "procurement_requested",
  "confirmed:procurement_in_progress": "procurement_started",
  "confirmed:stock_confirmed": "stock_confirmed",
  "confirmed:card_design_pending": "card_design_requested",
  "confirmed:printing": "printing_started",
  "confirmed:packaging": "packaging_started",
  "confirmed:ready_for_dispatch": "packaging_completed",
  "confirmed:dispatch_pending": "dispatch_requested",
  "confirmed:cancellation_pending": "cancellation_requested",
  "confirmed:failed": "order_failed",

  "procurement_required:procurement_in_progress": "procurement_started",
  "procurement_required:stock_confirmed": "stock_confirmed",
  "procurement_required:cancellation_pending": "cancellation_requested",
  "procurement_required:failed": "order_failed",

  "procurement_in_progress:stock_confirmed": "stock_confirmed",
  "procurement_in_progress:cancellation_pending": "cancellation_requested",
  "procurement_in_progress:failed": "order_failed",

  "stock_confirmed:card_design_pending": "card_design_requested",
  "stock_confirmed:card_design_approved": "card_design_approved",
  "stock_confirmed:printing": "printing_started",
  "stock_confirmed:packaging": "packaging_started",
  "stock_confirmed:ready_for_dispatch": "packaging_completed",
  "stock_confirmed:dispatch_pending": "dispatch_requested",
  "stock_confirmed:cancellation_pending": "cancellation_requested",
  "stock_confirmed:failed": "order_failed",

  "card_design_pending:card_design_approved": "card_design_approved",
  "card_design_pending:cancellation_pending": "cancellation_requested",
  "card_design_pending:failed": "order_failed",

  "card_design_approved:printing": "printing_started",
  "card_design_approved:packaging": "packaging_started",
  "card_design_approved:ready_for_dispatch": "packaging_completed",
  "card_design_approved:cancellation_pending": "cancellation_requested",
  "card_design_approved:failed": "order_failed",

  "printing:packaging": "printing_completed",
  "printing:cancellation_pending": "cancellation_requested",
  "printing:failed": "order_failed",

  "packaging:ready_for_dispatch": "packaging_completed",
  "packaging:cancellation_pending": "cancellation_requested",
  "packaging:failed": "order_failed",

  "ready_for_dispatch:dispatch_pending": "dispatch_requested",
  "ready_for_dispatch:dispatched": "order_dispatched",
  "ready_for_dispatch:cancellation_pending": "cancellation_requested",
  "ready_for_dispatch:failed": "order_failed",

  "dispatch_pending:dispatched": "order_dispatched",
  "dispatch_pending:cancellation_pending": "cancellation_requested",
  "dispatch_pending:failed": "order_failed",

  "dispatched:out_for_delivery": "out_for_delivery",
  "dispatched:delivered": "delivery_confirmed",
  "dispatched:failed": "order_failed",

  "out_for_delivery:delivered": "delivery_confirmed",
  "out_for_delivery:failed": "order_failed",

  "delivered:completed": "order_completed",
  "delivered:refund_pending": "refund_requested",

  "completed:refund_pending": "refund_requested",

  "cancellation_pending:cancelled": "cancellation_confirmed",
  "cancellation_pending:refund_pending": "refund_requested",
  "cancellation_pending:failed": "order_failed",

  "cancelled:refund_pending": "refund_requested",

  "failed:refund_pending": "refund_requested",
  "failed:cancelled": "cancellation_confirmed",

  "refund_pending:refunded": "refund_completed",
  "refund_pending:refund_failed": "refund_failed",

  "refund_failed:refund_pending": "refund_requested",
};

export function isOrderStatus(value: unknown): value is OrderStatus {
  return (
    typeof value === "string" &&
    (ORDER_STATUSES as readonly string[]).includes(value)
  );
}

export function isOrderEvent(value: unknown): value is OrderEvent {
  return (
    typeof value === "string" &&
    (ORDER_EVENTS as readonly string[]).includes(value)
  );
}

export function getAllowedOrderTransitions(
  status: OrderStatus,
): readonly OrderStatus[] {
  return ALLOWED_ORDER_TRANSITIONS[status] ?? [];
}

export function canTransitionOrder(
  from: OrderStatus,
  to: OrderStatus,
): boolean {
  return getAllowedOrderTransitions(from).includes(to);
}

export function assertOrderTransition(
  from: OrderStatus,
  to: OrderStatus,
): void {
  if (!isOrderStatus(from) || !isOrderStatus(to)) {
    throw new OrderLifecycleError(
      "INVALID_ORDER_STATUS",
      "The supplied order status is invalid.",
      { from, to },
    );
  }

  if (!canTransitionOrder(from, to)) {
    throw new OrderLifecycleError(
      "INVALID_ORDER_TRANSITION",
      `The order cannot transition from "${from}" to "${to}".`,
      {
        from,
        to,
        allowedTransitions: getAllowedOrderTransitions(from),
      },
    );
  }
}

export function getOrderTransitionEvent(
  from: OrderStatus,
  to: OrderStatus,
): OrderEvent {
  assertOrderTransition(from, to);

  const event = TRANSITION_EVENTS[`${from}:${to}`];

  if (!event) {
    throw new OrderLifecycleError(
      "INVALID_ORDER_EVENT",
      "No lifecycle event is configured for this order transition.",
      { from, to },
    );
  }

  return event;
}

export function createOrderTransition(
  from: OrderStatus,
  to: OrderStatus,
  options: OrderTransitionOptions = {},
): OrderLifecycleTransition {
  const event = getOrderTransitionEvent(from, to);
  const occurredAt = options.occurredAt ?? new Date().toISOString();

  if (Number.isNaN(Date.parse(occurredAt))) {
    throw new OrderLifecycleError(
      "INVALID_ORDER_TIMESTAMP",
      "The order transition timestamp is invalid.",
      { occurredAt },
    );
  }

  return {
    from,
    to,
    event,
    occurredAt,
    actorId: options.actorId ?? null,
    reason: options.reason ?? null,
    metadata: options.metadata,
  };
}

/**
 * Normal terminal states prevent further ordinary fulfilment.
 * Refund handling remains possible for cancelled or failed orders.
 */

export function isTerminalOrderStatus(
  status: OrderStatus,
): boolean {
  return (
    status === "completed" ||
    status === "cancelled" ||
    status === "refunded"
  );
}

export function isOrderPaid(status: OrderStatus): boolean {
  return ![
    "draft",
    "payment_pending",
    "failed",
    "cancelled",
  ].includes(status);
}

export function isOrderDelivered(status: OrderStatus): boolean {
  return [
    "delivered",
    "completed",
    "refund_pending",
    "refund_failed",
    "refunded",
  ].includes(status);
}

export function isOrderCompleted(status: OrderStatus): boolean {
  return status === "completed" || status === "refunded";
}

export function isOrderCancelled(status: OrderStatus): boolean {
  return status === "cancelled";
}

export function isOrderRefunded(status: OrderStatus): boolean {
  return status === "refunded";
}

export function isOrderRefundInProgress(
  status: OrderStatus,
): boolean {
  return (
    status === "refund_pending" ||
    status === "refund_failed"
  );
}

export function canRequestOrderCancellation(
  status: OrderStatus,
): boolean {
  return [
    "draft",
    "payment_pending",
    "paid",
    "confirmed",
    "procurement_required",
    "procurement_in_progress",
    "stock_confirmed",
    "card_design_pending",
    "card_design_approved",
    "printing",
    "packaging",
    "ready_for_dispatch",
    "dispatch_pending",
  ].includes(status);
}

export function assertOrderCanBeCancelled(
  status: OrderStatus,
): void {
  if (!canRequestOrderCancellation(status)) {
    throw new OrderLifecycleError(
      "ORDER_CANCELLATION_NOT_ALLOWED",
      `An order in "${status}" status cannot be cancelled through the normal cancellation process.`,
      { status },
    );
  }
}

export function isOrderExpired(
  record: Pick<OrderLifecycleRecord, "expiresAt">,
  now: Date = new Date(),
): boolean {
  if (!record.expiresAt) {
    return false;
  }

  const expiry = Date.parse(record.expiresAt);

  if (Number.isNaN(expiry)) {
    throw new OrderLifecycleError(
      "INVALID_ORDER_TIMESTAMP",
      "The order expiry timestamp is invalid.",
      { expiresAt: record.expiresAt },
    );
  }

  return now.getTime() >= expiry;
}

export function assertOrderNotExpired(
  record: Pick<OrderLifecycleRecord, "expiresAt">,
  now: Date = new Date(),
): void {
  if (isOrderExpired(record, now)) {
    throw new OrderLifecycleError(
      "ORDER_EXPIRED",
      "This order has expired and cannot continue through its normal lifecycle.",
      { expiresAt: record.expiresAt },
    );
  }
}

export function getOrderLifecycleError(
  error: unknown,
): OrderLifecycleError | null {
  if (error instanceof OrderLifecycleError) {
    return error;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "OrderLifecycleError" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error as OrderLifecycleError;
  }

  return null;
}

export function isOrderLifecycleError(
  error: unknown,
): error is OrderLifecycleError {
  return getOrderLifecycleError(error) !== null;
}
