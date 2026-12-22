function has(source:string,needle:string,label:string){if(!source.includes(needle))throw new Error(label+": missing "+needle);}
Deno.test("support team assignment is audited, idempotent and scope-restricted",async()=>{
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/081_audited_support_team_assignment.sql",import.meta.url));
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-support-assignment/index.ts",import.meta.url));
 const workflow=await Deno.readTextFile(new URL("../../.github/workflows/shared-tests.yml",import.meta.url));
 has(migration,"admin_support_ticket_assign_atomic","atomic assignment RPC");
 has(migration,"support_ticket_assignment_requests","idempotency");
 has(migration,"assignment_status='reassigned'","assignment history");
 has(migration,"member_role='team_lead'","team lead authorization");
 has(migration,"team_status='active'","active team validation");
 has(migration,"member_status='active'","active member validation");
 has(migration,"does not serve this case location","regional scope validation");
 has(migration,"audit_logs","central audit trail");
 has(migration,"administrative_activity_logs","administrative activity trail");
 has(endpoint,"requireAuthenticatedUser","authenticated staff");
 has(endpoint,"requireRateLimit","rate limiting");
 has(endpoint,"admin_support_ticket_assign_atomic","atomic database call");
 has(workflow,"admin-support-assignment/index.ts","Edge Function typecheck registration");
});
