import { assertEquals } from "jsr:@std/assert@1";
import { isPaymentAdapterRegistered, listRegisteredPaymentAdapters } from "./payment-adapter-registry.ts";
Deno.test("only reviewed server-side adapters are executable", () => {
  assertEquals(isPaymentAdapterRegistered("paystack"), true);
  assertEquals(isPaymentAdapterRegistered("flutterwave"), true);
  assertEquals(isPaymentAdapterRegistered("future_gateway"), false);
  assertEquals(listRegisteredPaymentAdapters().sort(), ["flutterwave", "paystack"]);
});
