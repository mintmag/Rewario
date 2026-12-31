import { parseRewardsHistoryPage, serializeRewardsAccount, serializeRewardsLedgerEntry } from "./rewards-read.ts";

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

Deno.test("rewards history pagination is bounded and rejects unknown filters", () => {
  assertEquals(parseRewardsHistoryPage({}).limit, 20);
  assertEquals(parseRewardsHistoryPage({ limit: 50, offset: 10000 }).offset, 10000);
  for (const [value, fragment] of [
    [{ limit: 0 }, "limit"], [{ limit: 51 }, "limit"], [{ offset: -1 }, "offset"],
    [{ offset: 10001 }, "offset"], [{ user_id: "attacker" }, "unsupported"],
  ] as Array<[Record<string, unknown>, string]>) {
    assertThrows(() => parseRewardsHistoryPage(value), fragment);
  }
});

Deno.test("rewards account projection preserves point precision and hides user identifiers", () => {
  const account = serializeRewardsAccount({
    id: "not-returned", user_id: "not-returned", account_status: "active",
    points_balance: "9007199254740993",
    lifetime_points_earned: "9007199254740993",
    lifetime_points_redeemed: "12",
  });
  assertEquals(account.points_balance, "9007199254740993");
  assertEquals(Object.keys(account).sort().join(","), "account_status,lifetime_points_earned,lifetime_points_redeemed,points_balance");
  assertThrows(() => serializeRewardsAccount({ account_status: "active", points_balance: "-1", lifetime_points_earned: "0", lifetime_points_redeemed: "0" }), "invalid");
});

Deno.test("rewards activity exposes no expiry, source identifiers or private metadata", () => {
  const entry = serializeRewardsLedgerEntry({
    id: "a4d5a3f0-8f15-4a35-8c4a-3e4e8f3e8b1a",
    entry_type: "purchase_earning", direction: "credit",
    points: "9007199254740993", balance_after: "9007199254740993",
    created_at: "2026-12-24T10:00:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z", source_id: "not-returned",
    metadata: { private: true },
  });
  assertEquals(entry.points, "9007199254740993");
  assertEquals(Object.keys(entry).sort().join(","), "balance_after,created_at,direction,entry_type,id,points");
  assertThrows(() => serializeRewardsLedgerEntry({ ...entry, entry_type: "expiration" }), "invalid");
});
