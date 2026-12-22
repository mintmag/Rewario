Deno.test("support SLA breach sweep is idempotent, bounded and Super Admin-only",async()=>{
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/085_support_sla_breach_sweep.sql",import.meta.url));
 for(const value of ["admin_support_sla_breach_sweep_atomic","role_key='super_admin'","LIMIT 500","FOR UPDATE OF s SKIP LOCKED","sla_first_response_breached","sla_resolution_breached","support_ticket_events_event_type_check","audit_logs","administrative_activity_logs","REVOKE ALL ON FUNCTION"]){
  if(!migration.includes(value))throw new Error("SLA breach sweep contract missing: "+value);
 }
});
