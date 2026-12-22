Deno.test("customer-wait SLA pauses only resolution and records audited resume intervals",async()=>{
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/089_support_sla_customer_wait_pause_resume.sql",import.meta.url));
 const smoke=await Deno.readTextFile(new URL("../sql/089_support_sla_customer_wait_pause_resume_smoke.sql",import.meta.url));
 for(const value of [
  "support_ticket_sla_pauses","waiting_for_customer",
  "resolution_due_at='infinity'::TIMESTAMPTZ","sla_resolution_paused","sla_resolution_resumed",
  "support_sla_business_seconds_between","support_sla_add_business_minutes",
  "First-response deadlines continue independently","audit_logs","administrative_activity_logs",
  "REVOKE ALL ON TABLE public.support_ticket_sla_pauses"
 ]) if(!migration.includes(value)) throw new Error("SLA customer-wait pause contract missing: "+value);
 if(!smoke.includes("waiting_for_internal_team"))throw new Error("Internal-team waiting must be covered by the SQL regression.");
});
