import { requestBillPayment, validateBillPaymentRequest } from "./providers/bills.adapter.js";

function assertEquals(actual, expected) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(fn, text) {
  try { fn(); } catch (error) {
    if (error instanceof Error && error.message.includes(text)) return;
    throw error;
  }
  throw new Error("Expected an error containing: " + text);
}

Deno.test("electricity bill requests validate meter type and NGN amount", () => {
  const value = validateBillPaymentRequest({
    category: "electricity", accountReference: "1234567890",
    meterType: "prepaid", amount: 5000
  });
  assertEquals(value.amountMinor, 500000);
  assertEquals(value.currency, "NGN");
  assertEquals(value.meterType, "prepaid");
});
Deno.test("television and internet requests require a package code", () => {
  const value = validateBillPaymentRequest({
    category: "television", accountReference: "IUC123456",
    packageCode: "family_pack", amount: 12000
  });
  assertEquals(value.packageCode, "family_pack");
  assertThrows(() => validateBillPaymentRequest({
    category: "internet", accountReference: "ACC12345", amount: 5000
  }), "package");
});
Deno.test("bill adapter rejects unsupported categories, malformed references and unsafe amounts", () => {
  assertThrows(() => validateBillPaymentRequest({
    category: "crypto", accountReference: "123456", amount: 1000
  }), "Choose electricity");
  assertThrows(() => validateBillPaymentRequest({
    category: "electricity", accountReference: "x", meterType: "prepaid", amount: 1000
  }), "reference");
  assertThrows(() => validateBillPaymentRequest({
    category: "electricity", accountReference: "123456", meterType: "prepaid", amount: 50
  }), "₦100");
});
Deno.test("bill adapter fails closed while partner approval is pending", async () => {
  try {
    await requestBillPayment({
      category: "electricity", accountReference: "12345678",
      meterType: "prepaid", amount: 2000
    });
  } catch (error) {
    assertEquals(error.code, "BILL_PROVIDER_NOT_CONFIGURED");
    assertEquals(error.status, "unavailable");
    return;
  }
  throw new Error("Bill payment must remain unavailable before partner approval.");
});
