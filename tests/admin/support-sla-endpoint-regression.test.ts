Deno.test("support SLA administration endpoint validates global Super Admin and delegates writes to atomic RPC",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-support-sla/index.ts",import.meta.url));
 if(!endpoint.includes("role_key===\"super_admin\"")||!endpoint.includes("scope_type===\"global\""))throw new Error("Global Super Admin check missing.");
 if(!endpoint.includes("requireRateLimit"))throw new Error("Rate limit missing.");
 if(!endpoint.includes("admin_support_sla_policy_manage_atomic"))throw new Error("Policy writes must use atomic audited RPC.");
 if(!endpoint.includes("firstResponseMinutes")||!endpoint.includes("resolutionMinutes"))throw new Error("SLA duration validation missing.");
 if(!endpoint.includes("allowedMethods:[\"GET\",\"POST\"]"))throw new Error("SLA endpoint methods not restricted.");
});

Deno.test("SLA endpoint exposes only supported clock modes through the atomic clock wrapper",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-support-sla/index.ts",import.meta.url));
 if(!endpoint.includes('const CLOCK_MODES=["calendar_minutes","business_minutes"]'))throw new Error("Clock-mode allowlist missing.");
 if(!endpoint.includes('admin_support_sla_policy_save_with_clock_atomic'))throw new Error("Save must use the audited clock-mode wrapper.");
 if(!endpoint.includes('p_sla_clock_mode:clockMode'))throw new Error("Selected clock mode is not passed to the atomic wrapper.");
 if(!endpoint.includes('sla_clock_mode, is_active')&&!endpoint.includes('sla_clock_mode,is_active'))throw new Error("Policy list must return clock mode.");
});
