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


Deno.test("Rewards catalogue is read-only, authenticated and never reveals private catalogue configuration", async () => {
  const endpoint = await source("supabase/functions/customer-rewards-catalogue/index.ts");
  const helper = await source("supabase/functions/_shared/rewards-catalogue.ts");
  const helperTests = await source("supabase/functions/_shared/rewards-catalogue.test.ts");
  const service = await source("js/services/rewards.service.js");
  const page = await source("customer/account/rewards.js");
  for (const required of ["requireAuthenticatedUser", "createSupabaseServiceRoleClient", "createSupabaseRateLimitStore", "getUserRateLimitIdentifier(user.id)", "redemption_enabled: false"]) {
    assertStringIncludes(endpoint, required);
  }
  assertStringIncludes(endpoint, '.select("id,item_code,item_name,description,item_type,points_cost,available_quantity,country_code,starts_at,ends_at")');
  assert(!endpoint.includes("item_configuration"));
  assertStringIncludes(helper, "buildRewardsCatalogueEligibility");
  assertStringIncludes(helper, "points_shortfall");
  assert(!helper.includes("item_configuration:"));
  assertStringIncludes(helperTests, "never enables redemption");
  assertStringIncludes(service, 'invokeAuthenticatedFunction("customer-rewards-catalogue"');
  assertStringIncludes(page, "loadCatalogue");
  assert(!page.includes("innerHTML"));
});

Deno.test("Rewards catalogue endpoint requires verified JWTs", async () => {
  const config = await source("supabase/config.toml");
  assertStringIncludes(config, "[functions.customer-rewards-catalogue]\nverify_jwt = true");
});


Deno.test("Rewards reservation RPCs are atomic, service-only and cancellation-safe", async () => {
  const migration = await source("supabase/migrations/107_atomic_rewards_redemption_reservations.sql");
  const smoke = await source("tests/sql/107_atomic_rewards_redemption_reservations_smoke.sql");
  const config = await source("supabase/config.toml");
  const service = await source("js/services/rewards.service.js");
  for (const required of [
    "reserve_reward_redemption_atomic",
    "cancel_reward_redemption_atomic",
    "pg_advisory_xact_lock",
    "FOR UPDATE",
    "available_quantity = available_quantity - 1",
    "reward-redemption-debit:",
    "reward-redemption-refund:",
    "reservation_status = 'released'",
    "reward_redemption_events_append_only",
    "per_user_limit",
  ]) assertStringIncludes(migration, required);
  assertStringIncludes(smoke, "has_function_privilege('authenticated'");
  assertStringIncludes(smoke, "SECURITY DEFINER");
  assertStringIncludes(service, "redemptionEnabled: false");
  assertStringIncludes(service, "REWARDS_REDEMPTION_NOT_CONFIGURED");
  assert(!config.includes("[functions.customer-create-reward-redemption]"));
  assert(!config.includes("[functions.customer-cancel-reward-redemption]"));
});
