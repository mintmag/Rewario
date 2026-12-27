import {
  parseGiftRedemptionOrderInput,
  parseGiftRedemptionSessionInput,
} from "./gift-redemption-orders.ts";

const token = "A".repeat(43);
function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(fn: () => unknown) {
  let thrown = false;
  try { fn(); } catch { thrown = true; }
  if (!thrown) throw new Error("Expected invalid redemption order input to be rejected.");
}
Deno.test("redemption session parser accepts a scoped token and normalizes the gift reference", () => {
  const result = parseGiftRedemptionSessionInput({ gift_reference: "rwabcdefgh12", access_token: token });
  assertEquals(result.giftReference, "RWABCDEFGH12");
  assertEquals(result.accessToken, token);
});
Deno.test("redemption order parser accepts valid airtime details", () => {
  const result = parseGiftRedemptionOrderInput({
    gift_reference: "RWABCDEFGH12",
    access_token: token,
    option_code: "airtime_ng",
    amount_minor: "50000",
    idempotency_key: "rw-redemption-request-000001",
    details: { phone_number: "+2348012345678", network: "MTN" },
  });
  assertEquals(result.amountMinor, "50000");
  assertEquals(result.details.network, "mtn");
});
Deno.test("redemption order parser rejects unsafe or malformed fields", () => {
  const base = {
    gift_reference: "RWABCDEFGH12",
    access_token: token,
    option_code: "airtime_ng",
    amount_minor: "50000",
    idempotency_key: "rw-redemption-request-000001",
    details: { phone_number: "+2348012345678", network: "mtn" },
  };
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, user_id: "spoof" }));
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, amount_minor: "0" }));
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, amount_minor: "1.50" }));
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, access_token: "short" }));
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, details: { ...base.details, redemption_secret: "secret" } }));
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, details: { phone_number: "08012345678", network: "mtn" } }));
});

Deno.test("redemption order parser accepts strict utility account details", () => {
  const result = parseGiftRedemptionOrderInput({
    gift_reference: "RWABCDEFGH12",
    access_token: token,
    option_code: "utility_ng",
    amount_minor: "250000",
    idempotency_key: "rw-utility-request-000001",
    details: {
      service_type: "electricity",
      provider_code: "ikeja_electric",
      customer_reference: "123456789012",
      account_type: "prepaid",
    },
  });
  assertEquals(result.details.service_type, "electricity");
  assertEquals(result.details.provider_code, "ikeja_electric");
  assertEquals(result.details.account_type, "prepaid");
});

Deno.test("utility redemption parser rejects unsupported providers and account types", () => {
  const base = {
    gift_reference: "RWABCDEFGH12",
    access_token: token,
    option_code: "utility_ng",
    amount_minor: "250000",
    idempotency_key: "rw-utility-request-000002",
    details: {
      service_type: "electricity",
      provider_code: "ikeja_electric",
      customer_reference: "123456789012",
      account_type: "prepaid",
    },
  };
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, details: { ...base.details, service_type: "unsupported" } }));
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, details: { ...base.details, account_type: "unknown" } }));
  assertThrows(() => parseGiftRedemptionOrderInput({ ...base, details: { ...base.details, customer_reference: " " } }));
});
