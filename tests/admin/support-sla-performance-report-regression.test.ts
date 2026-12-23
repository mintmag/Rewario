Deno.test("SLA performance report is global-admin-only, bounded and aggregate-only", async () => {
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/092_support_sla_performance_reporting.sql",import.meta.url));
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-support-sla-report/index.ts",import.meta.url));
 const html=await Deno.readTextFile(new URL("../../admin/support/index.html",import.meta.url));
 const ui=await Deno.readTextFile(new URL("../../admin/support/support.js",import.meta.url));
 const sql=migration.toLowerCase();
 for(const required of [
  "admin_support_sla_performance_report","security definer","scope_type='global'",
  "scope_id='*'","interval '90 days'","first_response_breached_at",
  "resolution_breached_at","sla_first_response_warning","sla_resolution_warning",
  "currently_paused","africa/lagos","idx_support_tickets_created_at_report",
  "idx_support_ticket_events_sla_report","revoke all on function"
 ])if(!sql.includes(required))throw new Error("Missing SLA report SQL contract: "+required);
 for(const required of ["admin_support_sla_performance_report","role_key","super_admin","90*24*60*60*1000","cacheControl:\"no-store\""])
  if(!endpoint.includes(required))throw new Error("Missing SLA report endpoint contract: "+required);
 for(const required of ["sla-report-heading","sla-report-from","sla-report-to","sla-report-metrics","sla-report-daily"])
  if(!html.includes(required))throw new Error("Missing SLA report UI: "+required);
 for(const required of ["loadSlaReport","admin-support-sla-report","first_response_breached","resolution_breached"])
  if(!ui.includes(required))throw new Error("Missing SLA report rendering contract: "+required);
 if(/message_body|customer_name|t\.user_id/i.test(migration))
  throw new Error("Aggregate SLA report must not return customer message or identity fields.");
});
