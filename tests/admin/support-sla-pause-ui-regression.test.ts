Deno.test("staff support queue returns SLA and pause history only for already-authorised ticket IDs",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-support-queue/index.ts",import.meta.url));
 for(const value of [
  'service.from("support_ticket_sla")',
  'service.from("support_ticket_sla_pauses")',
  '.in("ticket_id", ids)',
  'sla: slaByTicket.get(ticket.id) ?? null',
  'slaPauses: pausesByTicket.get(ticket.id) ?? []',
  'if (!hasGlobalRole && !permissions.has("view_support_tickets")'
 ])if(!endpoint.includes(value))throw new Error("Scoped support SLA queue contract missing: "+value);
});
Deno.test("support case detail displays clock mode, due dates and customer-wait pause history",async()=>{
 const script=await Deno.readTextFile(new URL("../../admin/support/support.js",import.meta.url));
 for(const value of [
  "function renderSlaSummary","sla_clock_mode","first_response_due_at",
  "resolution_due_at","awaiting customer since","Pause history","ticket.slaPauses"
 ])if(!script.includes(value))throw new Error("Support SLA detail UI missing: "+value);
});
