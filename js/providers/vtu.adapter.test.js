import { validateNigerianPhone, validateAirtimeRequest, validateDataRequest, requestAirtimeTopup, requestDataBundle } from "./vtu.adapter.js";

function assertEquals(actual, expected) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(fn, message) {
  try { fn(); } catch (error) {
    if (message && !String(error.message).includes(message)) throw new Error("Unexpected error: " + error.message);
    return;
  }
  throw new Error("Expected the operation to fail.");
}

Deno.test("Nigerian mobile numbers normalize international and local forms", () => {
  assertEquals(validateNigerianPhone("08012345678"), "08012345678");
  assertEquals(validateNigerianPhone("+234 801 234 5678"), "08012345678");
  assertEquals(validateNigerianPhone("080-1234-5678"), "08012345678");
});
Deno.test("invalid Nigerian mobile numbers are rejected", () => {
  assertThrows(() => validateNigerianPhone("12345"), "valid Nigerian");
  assertThrows(() => validateNigerianPhone("080123"), "valid Nigerian");
  assertThrows(() => validateNigerianPhone("07112345678"), "valid Nigerian");
});
Deno.test("airtime request validates network and bounded NGN amount", () => {
  const request = validateAirtimeRequest({ network: "mtn", phone: "08012345678", amount: 500 });
  assertEquals(request.amountMinor, 50000);
  assertEquals(request.currency, "NGN");
  assertThrows(() => validateAirtimeRequest({ network: "unknown", phone: "08012345678", amount: 500 }), "network");
  assertThrows(() => validateAirtimeRequest({ network: "mtn", phone: "08012345678", amount: 20 }), "between");
});
Deno.test("data request requires a selected bundle code", () => {
  const request = validateDataRequest({ network: "airtel", phone: "+2348012345678", bundleCode: "AIRTEL-1GB" });
  assertEquals(request.phone, "08012345678");
  assertThrows(() => validateDataRequest({ network: "airtel", phone: "08012345678", bundleCode: "" }), "bundle");
});
Deno.test("VTU adapter fails closed and never simulates a successful top-up", async () => {
  try { await requestAirtimeTopup({ network: "mtn", phone: "08012345678", amount: 100 }); }
  catch (error) { assertEquals(error.code, "VTU_PROVIDER_NOT_CONFIGURED"); return; }
  throw new Error("An unconfigured VTU provider must not report success.");
});
Deno.test("data adapter fails closed while provider approval is pending", async () => {
  try { await requestDataBundle({ network: "mtn", phone: "08012345678", bundleCode: "MTN-1GB" }); }
  catch (error) { assertEquals(error.code, "VTU_PROVIDER_NOT_CONFIGURED"); return; }
  throw new Error("An unconfigured VTU provider must not report success.");
});
