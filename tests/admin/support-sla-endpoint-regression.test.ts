Deno.test("support SLA administration endpoint validates global Super Admin and delegates writes to atomic RPC",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-support-sla/index.ts",import.meta.url));
 if(!endpoint.includes("role_key===\"super_admin\"")||!endpoint.includes("scope_type===\"global\""))throw new Error("Global Super Admin check missing.");
 if(!endpoint.includes("requireRateLimit"))throw new Error("Rate limit missing.");
 if(!endpoint.includes("admin_support_sla_policy_manage_atomic"))throw new Error("Policy writes must use atomic audited RPC.");
 if(!endpoint.includes("firstResponseMinutes")||!endpoint.includes("resolutionMinutes"))throw new Error("SLA duration validation missing.");
 if(!endpoint.includes("allowedMethods:[\"GET\",\"POST\"]"))throw new Error("SLA endpoint methods not restricted.");
});
