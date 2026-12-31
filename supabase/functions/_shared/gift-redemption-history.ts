/** Recipient-safe projection for redemption order history. */
export interface RecipientRedemptionOrder {
  order_id: string;
  option_code: string;
  option_name: string;
  redemption_type: string;
  amount_minor: string;
  currency_code: string;
  status: string;
  requested_at: string | null;
  fulfilled_at: string | null;
  failed_at: string | null;
  cancelled_at: string | null;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function toRecipientRedemptionOrder(row: Record<string, unknown>): RecipientRedemptionOrder {
  return {
    order_id: String(row.id ?? ""),
    option_code: String(row.option_code_snapshot ?? ""),
    option_name: String(row.option_name_snapshot ?? ""),
    redemption_type: String(row.redemption_type_snapshot ?? ""),
    amount_minor: String(row.amount_minor ?? "0"),
    currency_code: String(row.currency_code ?? ""),
    status: String(row.status ?? "unknown"),
    requested_at: nullableString(row.requested_at),
    fulfilled_at: nullableString(row.fulfilled_at),
    failed_at: nullableString(row.failed_at),
    cancelled_at: nullableString(row.cancelled_at),
  };
}
