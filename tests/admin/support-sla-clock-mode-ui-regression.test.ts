Deno.test("Super Admin support SLA editor exposes and persists the clock mode",async()=>{
 const html=await Deno.readTextFile(new URL("../../admin/support/index.html",import.meta.url));
 const script=await Deno.readTextFile(new URL("../../admin/support/support.js",import.meta.url));
 if(!html.includes('id="sla-clock-mode"'))throw new Error("Clock-mode selector missing.");
 if(!html.includes('value="business_minutes"'))throw new Error("Business-minute option missing.");
 if(!script.includes('clockMode:document.getElementById("sla-clock-mode")'))throw new Error("Clock-mode field is not wired.");
 if(!script.includes('slaClockMode:slaFields.clockMode.value'))throw new Error("Clock mode is not submitted.");
 if(!script.includes('policy.sla_clock_mode==="business_minutes"'))throw new Error("Policy list does not display its clock mode.");
});
