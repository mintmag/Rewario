Deno.test("SLA breach notification trigger is staff-only and idempotent", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/090_support_sla_staff_breach_notifications.sql", import.meta.url));
  const normalized = migration.toLowerCase();
  for (const required of [
    "support_sla_notification_policies","sla_first_response_breached","sla_resolution_breached",
    "notify_assigned_staff","notify_team_leads","notify_global_super_admins",
    "regional_support_team_members","support_ticket_assignments","user_roles",
    "on conflict (source_event_id,user_id)","security definer","set search_path = ''",
    "revoke all on function public.notify_support_sla_breach_staff_only()",
  ]) if (!normalized.includes(required)) throw new Error("Missing SLA notification contract: " + required);
  if (normalized.includes("v_ticket.user_id") || normalized.includes("select t.user_id"))
    throw new Error("SLA breach notifications must never target ticket customers.");
});
