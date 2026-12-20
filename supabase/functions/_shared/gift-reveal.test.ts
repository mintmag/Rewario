import { parseGiftRevealInput } from "./gift-reveal.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(fn: () => unknown) {
  let thrown = false;
  try { fn(); } catch { thrown = true; }
  if (!thrown) throw new Error("Expected invalid reveal input to be rejected.");
}

Deno.test("gift reveal parser normalizes the reference and accepts an eight-digit PIN", () => {
  const result = parseGiftRevealInput({ gift_reference: "rwabcdefgh12", reveal_pin: "00123456" });
  assertEquals(result.giftReference, "RWABCDEFGH12");
  assertEquals(result.revealPin, "00123456");
});
Deno.test("gift reveal parser rejects malformed references and PINs", () => {
  assertThrows(() => parseGiftRevealInput({ gift_reference: "BAD", reveal_pin: "00123456" }));
  assertThrows(() => parseGiftRevealInput({ gift_reference: "RWABCDEFGH12", reveal_pin: "1234567" }));
  assertThrows(() => parseGiftRevealInput({ gift_reference: "RWABCDEFGH12", reveal_pin: "1234567x" }));
});
Deno.test("gift reveal parser rejects unknown fields and non-object bodies", () => {
  assertThrows(() => parseGiftRevealInput({ gift_reference: "RWABCDEFGH12", reveal_pin: "00123456", user_id: "spoof" }));
  assertThrows(() => parseGiftRevealInput(null));
  assertThrows(() => parseGiftRevealInput([]));
});
