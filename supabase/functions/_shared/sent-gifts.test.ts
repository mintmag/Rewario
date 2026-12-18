import { parseSentGiftPageParameters } from "./sent-gifts.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(fn: () => unknown, fragment: string) {
  try { fn(); } catch (error) {
    if (error instanceof Error && error.message.includes(fragment)) return;
    throw error;
  }
  throw new Error("Expected an error containing: " + fragment);
}

Deno.test("sent-gift pagination defaults and bounds are strict", () => {
  const defaults = parseSentGiftPageParameters(new URLSearchParams());
  assertEquals(defaults.limit, 10);
  assertEquals(defaults.offset, 0);
  assertEquals(defaults.status, null);
  const bounded = parseSentGiftPageParameters(new URLSearchParams("limit=25&offset=5000"));
  assertEquals(bounded.limit, 25);
  assertEquals(bounded.offset, 5000);
});
Deno.test("sent-gift pagination rejects invalid limits and offsets", () => {
  for (const [query, fragment] of [["limit=0", "limit"], ["limit=26", "limit"], ["limit=1.5", "limit"], ["offset=-1", "offset"], ["offset=5001", "offset"], ["offset=NaN", "offset"]]) {
    assertThrows(() => parseSentGiftPageParameters(new URLSearchParams(query)), fragment);
  }
});
Deno.test("sent-gift filters allow only known lifecycle states", () => {
  assertEquals(parseSentGiftPageParameters(new URLSearchParams("status=opened")).status, "opened");
  assertThrows(() => parseSentGiftPageParameters(new URLSearchParams("status=unknown")), "status");
  assertThrows(() => parseSentGiftPageParameters(new URLSearchParams("sender_user_id=attacker")), "unsupported");
  assertThrows(() => parseSentGiftPageParameters(new URLSearchParams("limit=10&limit=20")), "duplicate");
});
