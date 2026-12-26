Deno.test("state launch is one joint customer decision backed by separate digital and physical readiness approvals", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261226120000_state_customer_launch_control.sql", import.meta.url));
  const giftResolver = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-redemption-coverage.ts", import.meta.url));
  const surpriseResolver = await Deno.readTextFile(new URL("../../supabase/functions/_shared/surprise-delivery.ts", import.meta.url));
  const adminEndpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-state-customer-launch/index.ts", import.meta.url));
  const release = await Deno.readTextFile(new URL("../../.github/workflows/production-customer-gift-edge-functions.yml", import.meta.url));
  const smoke = await Deno.readTextFile(new URL("../../tests/sql/production_post_deploy_smoke.sql", import.meta.url));

  for (const fragment of [
    "private.state_customer_launch",
    "digital_redemption_ready BOOLEAN NOT NULL DEFAULT FALSE",
    "surprises_fulfilment_ready BOOLEAN NOT NULL DEFAULT FALSE",
    "launch_state <> 'enabled'",
    "p_digital_ready AND p_surprises_ready",
    "statewide Surprises fulfilment",
    "private.state_customer_launch_events",
    "state_customer_launch_events_immutable",
    "state_customer_launch_events_no_truncate",
    "marketplace_merchant_product_listings",
    "price_checked_at >= v_now - INTERVAL '24 hours'",
    "surprise_delivery_state_schedules",
    "schedule.city_code = '*'",
    "zone_option.capacity_confirmed = TRUE",
    "private.require_state_customer_launch_enabled",
    "enforce_digital_gift_state_launch_on_insert",
    "enforce_surprise_order_state_launch_on_insert",
    "FOR SHARE OF launch",
    "private.service_launch_actor_role",
    "get_state_customer_launch_status",
    "get_state_customer_launch_admin_list",
    "change_state_customer_launch",
    "ENABLE ROW LEVEL SECURITY",
  ]) {
    if (!migration.includes(fragment)) throw new Error("Missing state launch safeguard: " + fragment);
  }
  if (!giftResolver.includes('service.rpc("get_state_customer_launch_status"') ||
      !giftResolver.includes("launchResult.data.available !== true")) {
    throw new Error("New digital gift drafts must be blocked unless the recipient's state is jointly launched.");
  }
  if (!surpriseResolver.includes('service.rpc("get_state_customer_launch_status"') ||
      !surpriseResolver.includes("launchResult.data.available !== true")) {
    throw new Error("New Surprises orders must be blocked unless the destination state is jointly launched.");
  }
  if (!adminEndpoint.includes("get_state_customer_launch_admin_list") ||
      !adminEndpoint.includes("change_state_customer_launch") ||
      !adminEndpoint.includes("requireAuthenticatedUser") ||
      !adminEndpoint.includes("idempotency-key") ||
      !adminEndpoint.includes("expected_version")) {
    throw new Error("State launch changes must use the authenticated, versioned admin endpoint.");
  }
  if (!release.includes("admin-state-customer-launch")) {
    throw new Error("State launch administration endpoint must be included in the controlled production release workflow.");
  }
  if (!smoke.includes("state_customer_launch_security_ok") ||
      !smoke.includes("count(*) = 37") ||
      !smoke.includes("count(*) = 125")) {
    throw new Error("Production smoke checks must verify fail-closed state controls and updated migration count.");
  }
});

Deno.test("cities remain operational metadata rather than independent customer launch gates", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261226120000_state_customer_launch_control.sql", import.meta.url));
  const giftResolver = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-redemption-coverage.ts", import.meta.url));
  const surpriseResolver = await Deno.readTextFile(new URL("../../supabase/functions/_shared/surprise-delivery.ts", import.meta.url));
  if (migration.includes("city_id UUID PRIMARY KEY") || migration.includes("city_code TEXT NOT NULL")) {
    throw new Error("The customer launch boundary must not be defined at city level.");
  }
  if (!giftResolver.includes("City is useful for nearby branch discovery, but it is not a customer-facing") ||
      !surpriseResolver.includes("an unlisted town is not a separate launch gate") ||
      !surpriseResolver.includes('row.city_code === "*"')) {
    throw new Error("City and LGA data must remain operational details under statewide activation.");
  }
});
