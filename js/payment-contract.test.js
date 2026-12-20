import { createIdempotencyKey, isSafeCheckoutUrl } from "./services/payment-contract.js";

function assertEquals(actual, expected) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
Deno.test("Paystack checkout URL must use its exact HTTPS host", () => {
  assertEquals(isSafeCheckoutUrl("https://checkout.paystack.com/abc", "paystack"), true);
  assertEquals(isSafeCheckoutUrl("https://checkout.paystack.com.evil.test/abc", "paystack"), false);
  assertEquals(isSafeCheckoutUrl("http://checkout.paystack.com/abc", "paystack"), false);
});
Deno.test("Flutterwave checkout URL must use its exact hosted-pay path", () => {
  assertEquals(isSafeCheckoutUrl("https://checkout.flutterwave.com/v3/hosted/pay/abc", "flutterwave"), true);
  assertEquals(isSafeCheckoutUrl("https://checkout.flutterwave.com/other/abc", "flutterwave"), false);
  assertEquals(isSafeCheckoutUrl("https://evil.test/v3/hosted/pay/abc", "flutterwave"), false);
});
Deno.test("checkout URL rejects credentials, ports and unsupported providers", () => {
  assertEquals(isSafeCheckoutUrl("https://user:pass@checkout.paystack.com/abc", "paystack"), false);
  assertEquals(isSafeCheckoutUrl("https://checkout.paystack.com:8443/abc", "paystack"), false);
  assertEquals(isSafeCheckoutUrl("https://checkout.paystack.com/abc", "other"), false);
});
Deno.test("idempotency keys use a safe prefix and cryptographically random UUID", () => {
  const key = createIdempotencyKey("rewario-gift");
  assertEquals(/^rewario-gift-[0-9a-f-]{36}$/i.test(key), true);
  let rejected = false;
  try { createIdempotencyKey("bad prefix"); } catch { rejected = true; }
  assertEquals(rejected, true);
});
