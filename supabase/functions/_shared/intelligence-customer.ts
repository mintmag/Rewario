/**
 * Customer-safe result shaping for Rewario Intelligence.
 * The upstream domain endpoints remain the source of truth and enforce
 * their own authentication, ownership checks and rate limits.
 */

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

function safeText(value: unknown, maximum = 160): string {
  return typeof value === "string" ? value.slice(0, maximum) : "";
}

function safeMinor(value: unknown): string | null {
  if (typeof value === "string" && /^\d{1,18}$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return null;
}

const GIFT_STATUS_LABELS: Record<string, string> = {
  draft: "Draft — payment and activation are not complete.",
  payment_pending: "Awaiting payment confirmation.",
  paid: "Payment has been recorded; check the activation state before treating the gift as ready.",
  activated: "The gift is active.",
  delivered: "The gift notification is marked as delivered.",
  scheduled: "The gift is scheduled.",
  opened: "The recipient has opened the gift.",
  partially_redeemed: "The recipient has redeemed part of the gift value.",
  redeemed: "The gift value has been fully redeemed.",
  expired: "The gift has expired.",
  refunded: "The gift is marked as refunded.",
  cancelled: "The gift is cancelled.",
};

export interface CustomerIntelligenceRecord {
  reference: string;
  status: string;
  status_explanation: string;
  created_at: string | null;
  currency: string | null;
  original_value_minor: string | null;
  remaining_value_minor: string | null;
  currency_exponent: number | null;
}

export function shapeSentGiftHistory(payload: unknown): {
  records: CustomerIntelligenceRecord[];
  hasMore: boolean;
  summary: string;
} {
  const root = record(payload);
  const data = record(root?.data);
  if (root?.success !== true || !Array.isArray(data?.gifts)) {
    throw new Error("The sent-gift service returned an unexpected response.");
  }
  const rows = data.gifts.slice(0, 5);
  const records = rows.map((item): CustomerIntelligenceRecord | null => {
    const gift = record(item);
    if (!gift) return null;
    const status = safeText(gift.status, 40);
    const exponent = typeof gift.currency_exponent === "number" &&
        Number.isInteger(gift.currency_exponent) &&
        gift.currency_exponent >= 0 && gift.currency_exponent <= 6
      ? gift.currency_exponent
      : null;
    return {
      reference: safeText(gift.gift_reference, 64),
      status,
      status_explanation: GIFT_STATUS_LABELS[status] ?? "The gift has a recorded status. Contact Rewario Support if you need help interpreting it.",
      created_at: safeText(gift.created_at, 40) || null,
      currency: safeText(gift.currency_code, 3) || null,
      original_value_minor: safeMinor(gift.original_value_minor),
      remaining_value_minor: safeMinor(gift.remaining_value_minor),
      currency_exponent: exponent,
    };
  }).filter((item): item is CustomerIntelligenceRecord => item !== null);
  const hasMore = record(data.pagination)?.has_more === true;
  return {
    records,
    hasMore,
    summary: records.length
      ? "These are the five most recent sent gifts available in your account history. Status explanations reflect the current records returned by Rewario."
      : "No sent gifts were found in the first page of your account history. This does not establish that no older gift exists.",
  };
}

export interface CustomerServiceRecord {
  transaction_reference: string;
  service: string;
  network: string;
  recipient: string;
  status: string;
  amount_minor: string | null;
  currency: string;
  created_at: string | null;
  completed_at: string | null;
}

export function shapeValueServiceHistory(payload: unknown): {
  records: CustomerServiceRecord[];
  hasMore: boolean;
  summary: string;
} {
  const root = record(payload);
  const data = record(root?.data);
  if (root?.success !== true || !Array.isArray(data?.purchases)) {
    throw new Error("The value-service history returned an unexpected response.");
  }
  const records = data.purchases.slice(0, 5).map((item): CustomerServiceRecord | null => {
    const purchase = record(item);
    if (!purchase) return null;
    return {
      transaction_reference: safeText(purchase.id, 64),
      service: safeText(purchase.service, 40),
      network: safeText(purchase.network, 40),
      recipient: safeText(purchase.recipient, 24),
      status: safeText(purchase.status, 40),
      amount_minor: safeMinor(purchase.amount_minor),
      currency: safeText(purchase.currency, 3),
      created_at: safeText(purchase.created_at, 40) || null,
      completed_at: safeText(purchase.completed_at, 40) || null,
    };
  }).filter((item): item is CustomerServiceRecord => item !== null);
  const total = typeof data.total === "number" && Number.isSafeInteger(data.total) && data.total >= 0
    ? data.total
    : records.length;
  const hasMore = data.has_more === true;
  return {
    records,
    hasMore,
    summary: records.length
      ? "These are the five most recent airtime, data or bill-service transactions in your account history. The provider-confirmed status is shown for each record."
      : total === 0
      ? "No value-service transactions were found in your account history."
      : "No transactions were returned for this page. Please try again.",
  };
}

export function extractConciergeAdvice(payload: unknown): UnknownRecord {
  const root = record(payload);
  const data = record(root?.data);
  if (root?.success !== true || !data || data.advisoryOnly !== true) {
    throw new Error("The Concierge returned an unexpected response.");
  }
  return data;
}
