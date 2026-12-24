import { assert, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const root = new URL("../../", import.meta.url);
async function source(path: string) {
  return await Deno.readTextFile(new URL(path, root));
}

Deno.test("customer rewards page displays permanent points and safe paginated activity", async () => {
  const html = await source("customer/account/rewards.html");
  const js = await source("customer/account/rewards.js");
  const service = await source("js/services/rewards.service.js");
  for (const id of ["rewards-balance", "rewards-earned", "rewards-redeemed", "rewards-activity", "rewards-load-more"]) {
    assertStringIncludes(html, `id="${id}"`);
  }
  assertStringIncludes(html, "do not expire or automatically decay");
  assertStringIncludes(js, "loadRewardsOverview");
  assertStringIncludes(js, "listRewardsActivity");
  assertStringIncludes(js, "BigInt");
  assertStringIncludes(js, "textContent");
  assert(!js.includes("innerHTML"));
  assertStringIncludes(service, 'invokeAuthenticatedFunction("customer-rewards-overview"');
  assertStringIncludes(service, 'invokeAuthenticatedFunction("customer-rewards-activity"');
  assertStringIncludes(service, "automaticPointDecay: false");
  assertStringIncludes(service, "REWARDS_REDEMPTION_NOT_CONFIGURED");
});

Deno.test("rewards read endpoints verify caller identity and apply per-user limits", async () => {
  const overview = await source("supabase/functions/customer-rewards-overview/index.ts");
  const activity = await source("supabase/functions/customer-rewards-activity/index.ts");
  for (const endpoint of [overview, activity]) {
    assertStringIncludes(endpoint, "requireAuthenticatedUser");
    assertStringIncludes(endpoint, "createSupabaseServiceRoleClient");
    assertStringIncludes(endpoint, "createSupabaseRateLimitStore");
    assertStringIncludes(endpoint, "getUserRateLimitIdentifier(user.id)");
    assert(!endpoint.includes("body.user_id"));
  }
  assertStringIncludes(activity, '.eq("reward_account_id", accountResult.data.id)');
  assertStringIncludes(activity, '.eq("user_id", user.id)');
  assert(!activity.includes("expires_at"));
  assert(!activity.includes("source_id"));
  assert(!activity.includes("metadata"));
});

Deno.test("reward customer endpoints require JWT verification", async () => {
  const config = await source("supabase/config.toml");
  assertStringIncludes(config, "[functions.customer-rewards-overview]\nverify_jwt = true");
  assertStringIncludes(config, "[functions.customer-rewards-activity]\nverify_jwt = true");
});
