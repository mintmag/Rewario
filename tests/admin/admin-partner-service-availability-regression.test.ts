function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": missing " + value);
}

Deno.test("partner service availability controls require a reason and expected version", async () => {
  const page = await Deno.readTextFile(new URL("../../admin/partner-services/partner-services.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-partner-service-availability/index.ts", import.meta.url));
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/094_audited_partner_service_availability_controls.sql", import.meta.url));
  assertIncludes(page, "actionControls", "reason-gated action controls");
  assertIncludes(page, "expected_updated_at", "optimistic concurrency payload");
  assertIncludes(page, "Idempotency-Key", "unique idempotency key");
  assertIncludes(page, "admin-partner-service-availability", "audited action endpoint");
  assertIncludes(endpoint, "admin_partner_service_availability_action_atomic", "atomic database action");
  assertIncludes(endpoint, "body.reason.trim().length < 20", "minimum reason length");
  assertIncludes(migration, "manage_partner_services", "server-side permission check");
  assertIncludes(migration, "offer_paused", "offer pause action");
  assertIncludes(migration, "integration_disabled", "integration disable action");
  assertIncludes(migration, "administrative_activity_logs", "administrative activity audit");
  assertIncludes(migration, "p_expected_updated_at", "stale-write protection");
  assertIncludes(migration, "p_idempotency_key", "database idempotency");
  if (page.includes("innerHTML")) throw new Error("Partner service actions must use safe DOM rendering.");
});
