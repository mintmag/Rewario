import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("production approval requires sender approval and exact latest proof digest", async()=>{
 const sql=await Deno.readTextFile(new URL("../../supabase/migrations/100_physical_card_production_approval.sql",import.meta.url));
 for(const token of ["approve_physical_card_production","v_order.payment_status <> 'paid'","v_order.sender_user_id = p_reviewer_user_id","v_revision.sender_review_status <> 'approved'","v_revision.content_hash <> p_content_hash","v_latest IS DISTINCT FROM p_revision_number","v_spec.production_ready","v_option.is_temporarily_unavailable","v_option.id IS NULL OR v_spec.id IS NULL","FOR UPDATE","surprise_print_production_approval_events"]) assertStringIncludes(sql,token);
 assertEquals(sql.includes("job_status = 'queued'"),false);
});

Deno.test("production approval endpoint never queues or dispatches",async()=>{
 const source=await Deno.readTextFile(new URL("../../supabase/functions/approve-physical-card-production/index.ts",import.meta.url));
 assertStringIncludes(source,"approve_physical_card_production");
 assertStringIncludes(source,"record_physical_card_production_approval");
 assertStringIncludes(source,"print_dispatch_enabled:false");
 assertEquals(source.includes(".update({job_status"),false);
});
