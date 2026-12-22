Deno.test("support SLA administration is super-admin-only, idempotent and audited",async()=>{
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/084_support_sla_policy_admin.sql",import.meta.url));
 if(!migration.includes("admin_support_sla_policy_manage_atomic"))throw new Error("Missing atomic SLA policy RPC.");
 if(!migration.includes("role_key='super_admin'"))throw new Error("SLA policy administration must be restricted to global Super Admin.");
 if(!migration.includes("support_sla_policy_requests"))throw new Error("Missing SLA policy idempotency ledger.");
 if(!migration.includes("audit_logs")||!migration.includes("administrative_activity_logs"))throw new Error("SLA policy changes must be audited.");
 if(!migration.includes("private.audit_payload_is_safe"))throw new Error("SLA policy audit safety validation is missing.");
 if(!migration.includes("resolution_minutes NOT BETWEEN p_first_response_minutes"))throw new Error("Resolution deadline must not precede response deadline.");
 if(!migration.includes("REVOKE ALL ON FUNCTION public.admin_support_sla_policy_manage_atomic"))throw new Error("SLA policy RPC execute permissions are not restricted.");
});
