import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { toRecipientRedemptionOrder } from "./gift-redemption-history.ts";

Deno.test("recipient redemption history returns only approved public fields", () => {
  const projected = toRecipientRedemptionOrder({
    id: "order-1",
    option_code_snapshot: "airtime_ng",
    option_name_snapshot: "Airtime",
    redemption_type_snapshot: "airtime",
    amount_minor: 250000,
    currency_code: "NGN",
    status: "pending",
    requested_at: "2026-12-18T10:00:00.000Z",
    fulfilled_at: null,
    failed_at: null,
    cancelled_at: null,
    details: { phone_number: "+2348000000000", redemption_secret: "must-not-leak" },
    provider_reference: "private-provider-reference",
    fulfilled_by: "private-actor-id",
    authorization_session_id: "private-session-id",
  });

  assertEquals(projected, {
    order_id: "order-1",
    option_code: "airtime_ng",
    option_name: "Airtime",
    redemption_type: "airtime",
    amount_minor: "250000",
    currency_code: "NGN",
    status: "pending",
    requested_at: "2026-12-18T10:00:00.000Z",
    fulfilled_at: null,
    failed_at: null,
    cancelled_at: null,
  });
  assertEquals(Object.keys(projected).includes("details"), false);
  assertEquals(Object.keys(projected).includes("provider_reference"), false);
  assertEquals(Object.keys(projected).includes("fulfilled_by"), false);
});

Deno.test("recipient redemption history normalises nullable timestamps and minor units", () => {
  const projected = toRecipientRedemptionOrder({ id: "order-2", amount_minor: 99, status: "fulfilled" });
  assertEquals(projected.amount_minor, "99");
  assertEquals(projected.requested_at, null);
  assertEquals(projected.fulfilled_at, null);
  assertEquals(projected.status, "fulfilled");
});
