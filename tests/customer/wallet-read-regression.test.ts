import { assert, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const root = new URL("../../", import.meta.url);
async function source(path: string) {
  return await Deno.readTextFile(new URL(path, root));
}

Deno.test("wallet customer page renders server-backed balance and paginated activity without direct database access", async () => {
  const html = await source("customer/account/wallet.html");
  const js = await source("customer/account/wallet.js");
  const service = await source("js/services/wallet.service.js");
  for (const id of ["wallet-balance", "wallet-account-state", "wallet-transactions", "wallet-load-more"]) {
    assertStringIncludes(html, `id="${id}"`);
  }
  assertStringIncludes(js, "loadWalletOverview");
  assertStringIncludes(js, "listWalletTransactions");
  assertStringIncludes(js, "textContent");
  assert(!js.includes("innerHTML"));
  assert(!service.includes('.from("credit_accounts")'));
  assert(!service.includes('.from("credit_ledger_entries")'));
  assertStringIncludes(service, 'invokeAuthenticatedFunction("customer-wallet-overview"');
  assertStringIncludes(service, 'invokeAuthenticatedFunction("customer-wallet-transactions"');
});

Deno.test("wallet read endpoints derive ownership from verified auth and use narrow field projections", async () => {
  const overview = await source("supabase/functions/customer-wallet-overview/index.ts");
  const history = await source("supabase/functions/customer-wallet-transactions/index.ts");
  for (const endpoint of [overview, history]) {
    assertStringIncludes(endpoint, "requireAuthenticatedUser");
    assertStringIncludes(endpoint, "createSupabaseServiceRoleClient");
    assertStringIncludes(endpoint, "createSupabaseRateLimitStore");
    assertStringIncludes(endpoint, "getUserRateLimitIdentifier(user.id)");
    assert(!endpoint.includes("body.user_id"));
    assert(!endpoint.includes("p_user_id: body"));
  }
  assertStringIncludes(overview, '.eq("user_id", user.id)');
  assertStringIncludes(overview, '.eq("account_type", "general")');
  assertStringIncludes(history, '.eq("account_id", accountResult.data.id)');
  assertStringIncludes(history, '.eq("user_id", user.id)');
  assert(!history.includes("metadata"));
  assert(!history.includes("reference_id"));
});

Deno.test("wallet top-ups remain disabled until payment integration is approved", async () => {
  const service = await source("js/services/wallet.service.js");
  const html = await source("customer/account/wallet.html");
  assertStringIncludes(service, "topUpEnabled: false");
  assertStringIncludes(service, "WALLET_TOPUP_NOT_CONFIGURED");
  assertStringIncludes(html, 'disabled aria-disabled="true"');
  assertStringIncludes(html, "approved payment flow is connected and verified");
});
