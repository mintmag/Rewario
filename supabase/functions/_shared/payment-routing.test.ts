import {
  assertExistingGiftPaymentProvider,
  assertGiftPaymentProviderRoute,
  resolveRequestedGiftPaymentProvider,
} from "./payment-routing.ts";
import type { ProviderRegistryState, ProviderRouteState } from "./payment-routing.ts";
import { assertEquals, assertThrows } from "jsr:@std/assert@1";
const active = (provider_code: string): ProviderRegistryState => ({
  provider_code, is_active: true, maintenance_mode: false, supports_collections: true,
});
const primary: ProviderRouteState = { is_enabled: true, maintenance_mode: false, is_primary: true };
const secondary: ProviderRouteState = { is_enabled: true, maintenance_mode: false, is_primary: false };
Deno.test("provider codes are validated without hard-coding a vendor list", () => {
  assertEquals(resolveRequestedGiftPaymentProvider("paystack"), "paystack");
  assertEquals(resolveRequestedGiftPaymentProvider("flutterwave"), "flutterwave");
  assertEquals(resolveRequestedGiftPaymentProvider("future_gateway"), "future_gateway");
  assertThrows(() => resolveRequestedGiftPaymentProvider("Invalid Gateway"));
  assertThrows(() => resolveRequestedGiftPaymentProvider({ provider: "paystack" }));
});
Deno.test("any enabled collection provider may be the primary or a secondary route", () => {
  assertGiftPaymentProviderRoute("future_gateway", active("future_gateway"), primary);
  assertGiftPaymentProviderRoute("paystack", active("paystack"), secondary);
  assertGiftPaymentProviderRoute("flutterwave", active("flutterwave"), primary);
});
Deno.test("inactive, maintenance and non-collection providers are rejected", () => {
  assertThrows(() => assertGiftPaymentProviderRoute("future_gateway", { ...active("future_gateway"), is_active: false }, primary));
  assertThrows(() => assertGiftPaymentProviderRoute("future_gateway", { ...active("future_gateway"), maintenance_mode: true }, primary));
  assertThrows(() => assertGiftPaymentProviderRoute("future_gateway", { ...active("future_gateway"), supports_collections: false }, primary));
  assertThrows(() => assertGiftPaymentProviderRoute("future_gateway", active("future_gateway"), { ...primary, is_enabled: false }));
  assertThrows(() => assertGiftPaymentProviderRoute("future_gateway", active("future_gateway"), { ...primary, maintenance_mode: true }));
});
Deno.test("existing payment provider remains immutable on retry", () => {
  assertExistingGiftPaymentProvider("paystack", null);
  assertExistingGiftPaymentProvider("flutterwave", "flutterwave");
  assertExistingGiftPaymentProvider("future_gateway", "future_gateway");
  assertThrows(() => assertExistingGiftPaymentProvider("paystack", "flutterwave"));
  assertThrows(() => assertExistingGiftPaymentProvider("invalid provider", null));
});
