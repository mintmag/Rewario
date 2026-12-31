import {
  clearOrderIdempotencyKey,
  createOrderFingerprint,
  formatMinor,
  getOrCreateOrderIdempotencyKey,
  parseMajorToMinor,
} from "./gift-redemption-contract.js";

function assertEquals(actual, expected) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(fn, fragment) {
  try { fn(); } catch (error) {
    if (error instanceof Error && error.message.includes(fragment)) return;
    throw error;
  }
  throw new Error("Expected an error containing: " + fragment);
}
function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

Deno.test("major currency values convert exactly to minor units", () => {
  assertEquals(parseMajorToMinor("500", 2), "50000");
  assertEquals(parseMajorToMinor("500.5", 2), "50050");
  assertEquals(parseMajorToMinor("0.01", 2), "1");
  assertEquals(parseMajorToMinor("12", 0), "12");
});
Deno.test("major currency parser rejects malformed and over-precision amounts", () => {
  for (const value of ["", "0", "-1", "01", "1e3", "NaN"]) {
    assertThrows(() => parseMajorToMinor(value, 2), "amount");
  }
  assertThrows(() => parseMajorToMinor("1.001", 2), "decimal places");
  assertThrows(() => parseMajorToMinor("1.2", 0), "decimal places");
  assertThrows(() => parseMajorToMinor("1", 5), "configuration");
});
Deno.test("minor-unit formatting never converts large balances through floating point", () => {
  assertEquals(formatMinor("12345678901234567890", "NGN", 2), "₦123,456,789,012,345,678.90");
  assertEquals(formatMinor("500", "NGN", 0), "₦500");
  assertEquals(formatMinor("bad", "NGN", 2), "Value unavailable");
});
Deno.test("order fingerprints are stable across detail key order and ignore unknown details", async () => {
  const first = await createOrderFingerprint({
    giftReference: "rwabc12345678", optionCode: "airtime",
    amountMinor: "50000", details: { phone_number: "+2348012345678", network: "mtn" },
  });
  const second = await createOrderFingerprint({
    giftReference: "RWABC12345678", optionCode: "airtime",
    amountMinor: "50000", details: { network: "mtn", ignored: "not accepted", phone_number: "+2348012345678" },
  });
  const changed = await createOrderFingerprint({
    giftReference: "RWABC12345678", optionCode: "airtime",
    amountMinor: "50001", details: { network: "mtn", phone_number: "+2348012345678" },
  });
  assertEquals(first, second);
  if (first === changed) throw new Error("A changed order must have a different fingerprint.");
});
Deno.test("an identical retry reuses its key and changed details receive a new key", () => {
  const storage = memoryStorage();
  let counter = 0;
  const makeId = () => "00000000-0000-4000-8000-" + String(++counter).padStart(12, "0");
  const first = getOrCreateOrderIdempotencyKey(storage, "RWABC12345678", "a".repeat(64), makeId);
  const retry = getOrCreateOrderIdempotencyKey(storage, "RWABC12345678", "a".repeat(64), makeId);
  const changed = getOrCreateOrderIdempotencyKey(storage, "RWABC12345678", "b".repeat(64), makeId);
  assertEquals(first, retry);
  if (first === changed) throw new Error("Changed order details must not reuse the prior key.");
  clearOrderIdempotencyKey(storage, "RWABC12345678");
  const afterClear = getOrCreateOrderIdempotencyKey(storage, "RWABC12345678", "b".repeat(64), makeId);
  if (afterClear === changed) throw new Error("A completed order key must be cleared.");
});
Deno.test("idempotency helpers preserve in-memory retries when tab storage is unavailable", () => {
  let counter = 0;
  const makeId = () => "00000000-0000-4000-8000-" + String(++counter).padStart(12, "0");
  const first = getOrCreateOrderIdempotencyKey(null, "RWNOSESSION123", "c".repeat(64), makeId);
  const retry = getOrCreateOrderIdempotencyKey(null, "RWNOSESSION123", "c".repeat(64), makeId);
  const changed = getOrCreateOrderIdempotencyKey(null, "RWNOSESSION123", "d".repeat(64), makeId);
  assertEquals(first, "rw-redemption-00000000-0000-4000-8000-000000000001");
  assertEquals(first, retry);
  if (changed === retry) throw new Error("Changed order details must receive a new key.");
});
