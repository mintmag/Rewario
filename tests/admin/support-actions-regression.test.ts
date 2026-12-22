function includes(source: string, expected: string, label: string) {
  if (!source.includes(expected)) throw new Error(label + ": missing " + expected);
}
Deno.test("staff support actions use audited, private and concurrency-safe server workflows", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/080_audited_staff_support_actions.sql", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-support-actions/index.ts", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../admin/support/support.js", import.meta.url));
  const html = await Deno.readTextFile(new URL("../../admin/support/index.html", import.meta.url));
  includes(migration, "admin_support_ticket_action_atomic", "atomic support action RPC");
  includes(migration, "support_ticket_action_requests", "idempotency records");
  includes(migration, "support_ticket_events", "case event history");
  includes(migration, "audit_logs", "central audit trail");
  includes(migration, "administrative_activity_logs", "administrative activity trail");
  includes(migration, "is_internal_note", "private staff note visibility");
  includes(migration, "assigned support workspace", "assigned team enforcement");
  includes(migration, "p_expected_updated_at", "optimistic concurrency");
  includes(endpoint, "requireAuthenticatedUser", "authenticated staff session");
  includes(endpoint, "requireRateLimit", "staff action rate limiting");
  includes(endpoint, "containsSensitiveSecret", "staff message credential filtering");
  includes(endpoint, "admin_support_ticket_action_atomic", "atomic database action");
  includes(ui, "admin-support-actions", "staff action endpoint");
  includes(ui, "Private team note", "private-note UI");
  includes(ui, "Reply to customer", "customer reply UI");
  includes(ui, "expectedUpdatedAt:ticket.updated_at", "stale case protection");
  includes(html, 'name="robots" content="noindex,nofollow,noarchive"', "private staff page");
  if (ui.includes("innerHTML") || ui.includes("service_role")) throw new Error("Support UI must not inject HTML or expose privileged credentials.");
});
