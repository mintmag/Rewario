import { parseGiftRedemptionAuthorizationInput } from "./gift-redemption.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(fn: () => unknown) {
  let thrown = false;
  try { fn(); } catch { thrown = true; }
  if (!thrown) throw new Error("Expected invalid redemption authorization input to be rejected.");
}
Deno.test("redemption authorization parser normalizes reference and secret", () => {
  const result = parseGiftRedemptionAuthorizationInput({
    gift_reference: "rwabcdefgh12",
    redemption_secret: "abcdefghjkmnpqrst234",
  });
  assertEquals(result.giftReference, "RWABCDEFGH12");
  assertEquals(result.redemptionSecret, "ABCDEFGHJKMNPQRST234");
});
Deno.test("redemption authorization parser rejects malformed secret and reference", () => {
  assertThrows(() => parseGiftRedemptionAuthorizationInput({ gift_reference: "BAD", redemption_secret: "ABCDEFGHJKMNPQRST234" }));
  assertThrows(() => parseGiftRedemptionAuthorizationInput({ gift_reference: "RWABCDEFGH12", redemption_secret: "ABCDEFGHJKLMNPQRST2" }));
  assertThrows(() => parseGiftRedemptionAuthorizationInput({ gift_reference: "RWABCDEFGH12", redemption_secret: "ABCDEFGHJKLMNPQRST23O" }));
});
Deno.test("redemption authorization parser rejects unknown fields", () => {
  assertThrows(() => parseGiftRedemptionAuthorizationInput({
    gift_reference: "RWABCDEFGH12",
    redemption_secret: "ABCDEFGHJKMNPQRST234",
    user_id: "spoof",
  }));
});
