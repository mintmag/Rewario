Deno.test("scheduled support SLA monitor verifies timestamped HMAC and delegates to a bounded atomic system RPC",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/support-sla-scheduler/index.ts",import.meta.url));
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/086_scheduled_support_sla_monitor.sql",import.meta.url));
 const config=await Deno.readTextFile(new URL("../../supabase/config.toml",import.meta.url));
 for(const value of ["SUPPORT_SLA_SCHEDULER_SECRET","x-rewario-timestamp","x-rewario-signature","crypto.subtle.importKey","MAX_CLOCK_SKEW_SECONDS","system_support_sla_breach_sweep_atomic","payload.run_id"]){
  if(!endpoint.includes(value))throw new Error("Signed SLA scheduler endpoint contract missing: "+value);
 }
 for(const value of ["LIMIT 500","pg_advisory_xact_lock","support_sla_monitor_runs","actor_type","system_scheduler","REVOKE ALL ON FUNCTION","TO service_role"]){
  if(!migration.includes(value))throw new Error("System SLA monitor migration contract missing: "+value);
 }
 if(!config.includes("[functions.support-sla-scheduler]")||!config.includes("verify_jwt = false"))throw new Error("Scheduler receiver config missing.");
 if(endpoint.includes("SUPABASE_SERVICE_ROLE_KEY"))throw new Error("Endpoint must use the shared server-side service-role client.");
});
