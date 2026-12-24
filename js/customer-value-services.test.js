import {
  createWalletTopUp,
  getWalletServiceStatus,
  listWalletTransactions,
  loadWalletOverview
} from "./services/wallet.service.js";
import {
  getRewardsServiceStatus,
  listRewardsActivity,
  loadRewardsOverview,
  redeemRewardPoints
} from "./services/rewards.service.js";

function assertEquals(actual, expected) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
async function assertRejectsCode(promise, code) {
  try { await promise; } catch (error) {
    assertEquals(error.code, code);
    assertEquals(error.status, "unavailable");
    return;
  }
  throw new Error("Expected a disabled service response.");
}

Deno.test("Rewario Credit exposes no direct browser financial-table access", () => {
  const status = getWalletServiceStatus();
  assertEquals(status.directTableAccess, false);
  assertEquals(status.status, "read_only");
  assertEquals(status.overviewEnabled, true);
  assertEquals(status.ledgerEnabled, true);
  assertEquals(status.topUpEnabled, false);
});
Deno.test("wallet top-up remains disabled while read-only overview and ledger APIs are enabled", async () => {
  const status = getWalletServiceStatus();
  assertEquals(status.overviewEnabled, true);
  assertEquals(status.ledgerEnabled, true);
  await assertRejectsCode(createWalletTopUp(1000), "WALLET_TOPUP_NOT_CONFIGURED");
});
Deno.test("wallet requests validate page bounds and top-up amount", async () => {
  try { await listWalletTransactions({ limit: 100 }); throw new Error("Expected invalid page rejection."); }
  catch (error) { if (!(error instanceof RangeError)) throw error; }
  try { await createWalletTopUp(50); throw new Error("Expected invalid top-up rejection."); }
  catch (error) { if (!(error instanceof TypeError)) throw error; }
});
Deno.test("Rewards points are a separate read-only loyalty balance that never decays", () => {
  const status = getRewardsServiceStatus();
  assertEquals(status.status, "read_only");
  assertEquals(status.overviewEnabled, true);
  assertEquals(status.historyEnabled, true);
  assertEquals(status.automaticPointDecay, false);
  assertEquals(status.redemptionEnabled, false);
});
Deno.test("rewards pagination is validated and redemption remains disabled", async () => {
  try { await listRewardsActivity({ limit: 100 }); throw new Error("Expected invalid page rejection."); }
  catch (error) { if (!(error instanceof RangeError)) throw error; }
  await assertRejectsCode(redeemRewardPoints(100), "REWARDS_REDEMPTION_NOT_CONFIGURED");
  try { await redeemRewardPoints(0); throw new Error("Expected invalid points rejection."); }
  catch (error) { if (!(error instanceof TypeError)) throw error; }
});
