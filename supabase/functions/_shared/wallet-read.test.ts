import { parseWalletHistoryPage, serializeWalletAccount, serializeWalletLedgerEntry } from "./wallet-read.ts";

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

Deno.test("wallet history pagination defaults and bounds are strict", () => {
  const defaults = parseWalletHistoryPage({});
  assertEquals(defaults.limit, 20);
  assertEquals(defaults.offset, 0);
  const bounded = parseWalletHistoryPage({ limit: 50, offset: 10000 });
  assertEquals(bounded.limit, 50);
  assertEquals(bounded.offset, 10000);
  for (const [value, fragment] of [
    [{ limit: 0 }, "limit"],
    [{ limit: 51 }, "limit"],
    [{ limit: 1.2 }, "limit"],
    [{ offset: -1 }, "offset"],
    [{ offset: 10001 }, "offset"],
    [{ offset: "2" }, "offset"],
    [{ user_id: "attacker" }, "unsupported"],
  ] as Array<[Record<string, unknown>, string]>) {
    assertThrows(() => parseWalletHistoryPage(value), fragment);
  }
});

Deno.test("wallet account projection exposes only supported NGN general account fields", () => {
  const account = serializeWalletAccount({
    id: "not-returned",
    account_type: "general",
    status: "active",
    currency_code: "NGN",
    available_balance_minor: "120050",
    user_id: "not-returned",
  });
  assertEquals(account.available_balance_minor, "120050");
  assertEquals(account.currency_code, "NGN");
  assertEquals(Object.keys(account).sort().join(","), "account_type,available_balance_minor,currency_code,status");
  assertThrows(() => serializeWalletAccount({ account_type: "gift_only", status: "active", currency_code: "NGN", available_balance_minor: "1" }), "supported");
  assertThrows(() => serializeWalletAccount({ account_type: "general", status: "active", currency_code: "USD", available_balance_minor: "1" }), "supported");
});

Deno.test("wallet ledger projection excludes private metadata and preserves bigint precision", () => {
  const entry = serializeWalletLedgerEntry({
    id: "a4d5a3f0-8f15-4a35-8c4a-3e4e8f3e8b1a",
    entry_type: "top_up",
    direction: "credit",
    amount_minor: "9007199254740993",
    balance_after_minor: "9007199254740993",
    currency_code: "NGN",
    created_at: "2026-12-24T10:00:00.000Z",
    metadata: { private: "not-returned" },
    reference_id: "not-returned",
  });
  assertEquals(entry.amount_minor, "9007199254740993");
  assertEquals(Object.keys(entry).sort().join(","), "amount_minor,balance_after_minor,created_at,currency_code,direction,entry_type,id");
  assertThrows(() => serializeWalletLedgerEntry({ ...entry, direction: "creditor" }), "invalid");
  assertThrows(() => serializeWalletLedgerEntry({ ...entry, amount_minor: "-1" }), "invalid");
});
