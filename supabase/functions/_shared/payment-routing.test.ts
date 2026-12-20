import {
  assertExistingGiftPaymentProvider,
  assertGiftPaymentProviderRoute,
  resolveRequestedGiftPaymentProvider,
} from "./payment-routing.ts";
import type { ProviderRegistryState, ProviderRouteState } from "./payment-routing.ts";
import { assertEquals, assertThrows } from "jsr:@std/assert@1";

const paystack: ProviderRegistryState = {
  provider_code: "paystack",
  is_active: true,
  maintenance_mode: false,
  supports_collections: true,
};
const flutterwave: ProviderRegistryState = {
  provider_code: "flutterwave",
  is_active: true,
  maintenance_mode: false,
  supports_collections: true,
};
const primaryRoute: ProviderRouteState = {
  is_enabled: true,
  maintenance_mode: false,
  is_primary: true,
};
const backupRoute: ProviderRouteState = {
  is_enabled: true,
  maintenance_mode: false,
  is_primary: false,
};

Deno.test("Payment provider defaults to Paystack when omitted", () => {
  assertEquals(resolveRequestedGiftPaymentProvider(undefined), "paystack");
});

Deno.test("Payment provider accepts explicit Paystack and Flutterwave selection", () => {
  assertEquals(resolveRequestedGiftPaymentProvider("paystack"), "paystack");
  assertEquals(resolveRequestedGiftPaymentProvider("flutterwave"), "flutterwave");
});

Deno.test("Payment provider selection rejects unsupported values", () => {
  assertThrows(() => resolveRequestedGiftPaymentProvider("unknown"));
  assertThrows(() => resolveRequestedGiftPaymentProvider({ provider: "paystack" }));
});

Deno.test("Paystack is accepted only on its enabled primary route", () => {
  assertGiftPaymentProviderRoute("paystack", paystack, primaryRoute);
  assertThrows(() => assertGiftPaymentProviderRoute("paystack", paystack, backupRoute));
  assertThrows(() => assertGiftPaymentProviderRoute("paystack", paystack, {
    ...primaryRoute,
    is_enabled: false,
  }));
});

Deno.test("Flutterwave is accepted only on an enabled non-primary backup route", () => {
  assertGiftPaymentProviderRoute("flutterwave", flutterwave, backupRoute);
  assertThrows(() => assertGiftPaymentProviderRoute("flutterwave", flutterwave, primaryRoute));
  assertThrows(() => assertGiftPaymentProviderRoute("flutterwave", flutterwave, {
    ...backupRoute,
    maintenance_mode: true,
  }));
});

Deno.test("Inactive or non-collection providers are rejected", () => {
  assertThrows(() => assertGiftPaymentProviderRoute("paystack", {
    ...paystack,
    is_active: false,
  }, primaryRoute));
  assertThrows(() => assertGiftPaymentProviderRoute("flutterwave", {
    ...flutterwave,
    supports_collections: false,
  }, backupRoute));
});

Deno.test("Existing payment provider remains immutable on retry", () => {
  assertExistingGiftPaymentProvider("paystack", null);
  assertExistingGiftPaymentProvider("paystack", "paystack");
  assertExistingGiftPaymentProvider("flutterwave", "flutterwave");
  assertThrows(() => assertExistingGiftPaymentProvider("paystack", "flutterwave"));
  assertThrows(() => assertExistingGiftPaymentProvider("unknown", null));
});
