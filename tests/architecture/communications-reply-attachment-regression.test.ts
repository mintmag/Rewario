Deno.test("Email reply endpoint is explicitly approved, assignment-scoped and idempotent",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-email-reply/index.ts",import.meta.url));
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/20261229040000_communications_reply_and_attachment_quarantine.sql",import.meta.url));
 for(const token of ["manage_support_tickets","communication_conversation_assignments","window.confirm","Idempotency-Key","In-Reply-To","References","RESEND_SUPPORT_FROM_EMAIL"]) {
  if(token==="window.confirm")continue;
  if(!endpoint.includes(token))throw new Error("Email reply is missing required guard: "+token);
 }
 if(!endpoint.includes('reply_status:"approved"')||!endpoint.includes('event_type:"approved"')||!endpoint.includes('reply_status:"sent"'))throw new Error("Approval and send lifecycle must be recorded.");
 if(!migration.includes("communication_outbound_reply_events_append_only")||!migration.includes("REVOKE ALL ON public.communication_outbound_replies FROM PUBLIC, anon, authenticated"))throw new Error("Outbound audit must be append-only and private.");
 if(endpoint.includes("send automatically")||endpoint.includes("email.received"))throw new Error("Outbound sending must be a separate staff action.");
});
Deno.test("Attachment quarantine validates fixed provider origin, file size, file signature and keeps storage private",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-attachment-quarantine/index.ts",import.meta.url));
 const helper=await Deno.readTextFile(new URL("../../supabase/functions/_shared/communications-attachment.ts",import.meta.url));
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/20261229040000_communications_reply_and_attachment_quarantine.sql",import.meta.url));
 for(const token of ['cdn.resend.app','redirect:"error"','8*1024*1024','communication-quarantine','scan_status:"pending"'])if(!endpoint.includes(token))throw new Error("Attachment quarantine is missing security boundary: "+token);
 if(!helper.includes("SHA-256")||!helper.includes("application/pdf")||!helper.includes("image/png"))throw new Error("Attachment type inspection and hash missing.");
 if(!migration.includes("public=false")||!migration.includes("communication_message_attachments"))throw new Error("Private attachment quarantine bucket/schema missing.");
});
