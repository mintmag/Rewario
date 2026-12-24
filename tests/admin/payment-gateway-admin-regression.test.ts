const read = (path: string) => Deno.readTextFile(new URL(path, import.meta.url));
Deno.test("payment gateway workspace exposes registration, activation and primary switching", async () => {
  const [html, js, endpoint, paymentService] = await Promise.all([
    read("../../admin/payments/index.html"),
    read("../../admin/payments/providers.js"),
    read("../../supabase/functions/admin-payment-providers/index.ts"),
    read("../../js/services/payment.service.js"),
  ]);
  for (const text of ["register_gateway_route", "set_primary", "set_enabled"]) {
    if (!endpoint.includes(text) && !js.includes(text)) throw new Error("Missing gateway action: " + text);
  }
  if (!paymentService.includes("provider = null") || !paymentService.includes("if (provider !== null && provider !== undefined) request.provider = provider;")) {
    throw new Error("Customer checkout must defer provider choice to the configured primary unless explicitly selected.");
  }
  if (!html.includes("Register disabled gateway route") || !html.includes("Make primary")) {
    throw new Error("Gateway administration controls are missing.");
  }
  if (!endpoint.includes('requirePermission(user.id, "manage_payment_integrations"')) {
    throw new Error("Gateway administration permission check is missing.");
  }
  if (!endpoint.includes("credential_secret_configured") || endpoint.includes("PAYSTACK_SECRET_KEY")) {
    throw new Error("Gateway secrets must be checked by configured secret name, not hard-coded or returned.");
  }
});
Deno.test("payment gateway database migration keeps changes audited and client RPC access private", async () => {
  const migration = await read("../../supabase/migrations/098_payment_gateway_management.sql");
  const smoke = await read("../../tests/sql/098_payment_gateway_management_smoke.sql");
  for (const required of [
    "payment_provider_routing_audit",
    "admin_set_primary_payment_route",
    "admin_set_payment_route_enabled",
    "admin_register_payment_gateway_route",
    "pg_advisory_xact_lock",
    "REVOKE ALL ON FUNCTION",
  ]) if (!migration.includes(required)) throw new Error("Missing migration security contract: " + required);
  if (!smoke.includes("has_function_privilege('authenticated'")) {
    throw new Error("SQL smoke test does not check client RPC denial.");
  }
});
Deno.test("new gift payment defaults to the configured primary route and preserves the original provider", async () => {
  const create = await read("../../supabase/functions/create-payment/index.ts");
  if (!create.includes('.eq("is_primary", true)') ||
      !create.includes("input.provider ?? \"configured_primary\"") ||
      !create.includes("isPaymentAdapterRegistered")) {
    throw new Error("Gift checkout is not using the configured primary provider registry.");
  }
  if (!create.includes("payment.provider_config_id")) {
    throw new Error("Existing payment provider assignment must remain immutable.");
  }
});
