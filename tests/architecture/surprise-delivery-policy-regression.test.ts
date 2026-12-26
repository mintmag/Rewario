Deno.test("Surprises delivery policy launches locally and reserves inter-state activation for the Global Super Admin", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261226030000_global_surprise_delivery_policy.sql", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-surprise-delivery-policy/index.ts", import.meta.url));
  const adminHtml = await Deno.readTextFile(new URL("../../admin/surprises.html", import.meta.url));
  const adminJs = await Deno.readTextFile(new URL("../../admin/surprises.js", import.meta.url));
  for (const expected of [
    "same_state_only", "selected_inter_state_routes",
    "inter_state_delivery_enabled BOOLEAN NOT NULL DEFAULT FALSE",
    "surprise_delivery_route_rules", "surprise_delivery_policy_audit",
    "globally_approved", "maximum_business_days",
    "delivery_estimate_earliest_at", "delivery_estimate_latest_at",
  ]) {
    if (!migration.includes(expected)) throw new Error("Missing delivery-policy migration contract: " + expected);
  }
  if (!endpoint.includes('hasRole(user.id, "super_admin"') ||
      !endpoint.includes("operational_capacity_confirmed") ||
      !endpoint.includes("globally_approved: true") ||
      !endpoint.includes("official Rewario location registry")) {
    throw new Error("Only the Global Super Admin may authorise a route, and state codes must be validated.");
  }
  if (!adminHtml.includes("Global Super Admin") ||
      !adminHtml.includes("operational capacity") ||
      !adminJs.includes("admin-surprise-delivery-policy")) {
    throw new Error("Global delivery policy controls are missing from the Surprises administration page.");
  }
});
