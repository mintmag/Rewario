function has(source:string,needle:string,label:string){if(!source.includes(needle))throw new Error(label+": missing "+needle);}
Deno.test("support escalation uses existing rules, scoped permissions and immutable history",async()=>{
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/082_rule_driven_support_escalation.sql",import.meta.url));
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-support-escalation/index.ts",import.meta.url));
 const workflow=await Deno.readTextFile(new URL("../../.github/workflows/shared-tests.yml",import.meta.url));
 has(migration,"admin_support_ticket_escalate_atomic","atomic escalation RPC");
 has(migration,"support_ticket_escalation_requests","idempotency");
 has(migration,"support_escalation_rules","existing rule registry");
 has(migration,"escalation_after_minutes","elapsed-time threshold");
 has(migration,"minimum_priority","priority threshold");
 has(migration,"escalation_level DESC","highest-level rule selection");
 has(migration,"support_ticket_escalations","escalation history");
 has(migration,"support_ticket_events","case event history");
 has(migration,"audit_logs","central audit trail");
 has(migration,"administrative_activity_logs","administrative activity trail");
 has(migration,"member_role='team_lead'","team lead authorisation");
 has(endpoint,"requireAuthenticatedUser","authenticated staff");
 has(endpoint,"requireRateLimit","rate limiting");
 has(endpoint,"admin_support_ticket_escalate_atomic","atomic database call");
 has(workflow,"admin-support-escalation/index.ts","Edge Function typecheck registration");
});
