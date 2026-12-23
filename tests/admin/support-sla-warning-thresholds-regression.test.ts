Deno.test("SLA pre-breach warnings are configurable, bounded, and staff-only", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/091_support_sla_warning_thresholds.sql", import.meta.url));
  const normalized = migration.toLowerCase();
  for (const required of [
    "support_sla_warning_policies","sla_first_response_warning","sla_resolution_warning",
    "threshold_minutes between 1 and 10080","admin_support_sla_warning_policy_save_atomic",
    "admin_support_sla_warning_sweep_atomic","limit 500","for update of s skip locked",
    "support_sla_business_seconds_between","waiting_for_customer",
    "regional_support_team_members","support_ticket_assignments","user_roles",
    "on conflict (source_event_id,user_id)","security definer","set search_path=''",
    "revoke all on function public.notify_support_sla_warning_staff_only()",
    "audit_logs","administrative_activity_logs",
  ]) if (!normalized.includes(required)) throw new Error("Missing SLA warning contract: " + required);
  if (normalized.includes("v_ticket.user_id") || normalized.includes("select t.user_id"))
    throw new Error("SLA warnings must never target ticket customers.");
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-support-sla/index.ts", import.meta.url));
  const html = await Deno.readTextFile(new URL("../../admin/support/index.html", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../admin/support/support.js", import.meta.url));
  for (const value of ["warning-policy-save","warning-sweep","warningPolicies","admin_support_sla_warning_policy_save_atomic","admin_support_sla_warning_sweep_atomic"])
    if (!endpoint.includes(value)) throw new Error("Admin SLA endpoint is missing warning support: " + value);
  for (const value of ["sla-warning-heading","sla-warning-list","sla-warning-sweep"])
    if (!html.includes(value)) throw new Error("Admin SLA warning UI is missing: " + value);
  for (const value of ["renderSlaWarningPolicies","thresholdMinutes","notifyGlobalSuperAdmins"])
    if (!ui.includes(value)) throw new Error("Admin SLA warning controls are missing: " + value);
});
