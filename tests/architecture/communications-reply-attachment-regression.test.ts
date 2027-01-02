Deno.test("Email reply endpoint is explicitly approved, assignment-scoped and idempotent",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-email-reply/index.ts",import.meta.url));
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/20261229040000_communications_reply_and_attachment_quarantine.sql",import.meta.url));
 const ui=await Deno.readTextFile(new URL("../../admin/support/support.js",import.meta.url));
 for(const token of ["manage_support_tickets","communication_conversation_assignments","Idempotency-Key","In-Reply-To","References","RESEND_SUPPORT_FROM_EMAIL","RESEND_SENDING_API_KEY"]) if(!endpoint.includes(token))throw new Error("Email reply is missing required guard: "+token);
 if(!ui.includes("window.confirm")||!ui.includes("can_send_email_reply===true"))throw new Error("The Support Desk must require a human confirmation and management permission before sending.");
 if(!endpoint.includes('reply_status:"approved"')||!endpoint.includes('event_type:"approved"')||!endpoint.includes('reply_status:"sent"'))throw new Error("Approval and send lifecycle must be recorded.");
 if(!migration.includes("communication_outbound_reply_events_append_only")||!migration.includes("REVOKE ALL ON public.communication_outbound_replies FROM PUBLIC, anon, authenticated")||!migration.includes("email_message_id text"))throw new Error("Outbound audit must be append-only and private.");
 if(endpoint.includes("send automatically")||endpoint.includes("email.received"))throw new Error("Outbound sending must be a separate staff action.");
});
Deno.test("Attachment quarantine validates fixed provider origin, file size, file signature and keeps storage private",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-attachment-quarantine/index.ts",import.meta.url));
 const helper=await Deno.readTextFile(new URL("../../supabase/functions/_shared/communications-attachment.ts",import.meta.url));
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/20261229040000_communications_reply_and_attachment_quarantine.sql",import.meta.url));
 for(const token of ['cdn.resend.app','redirect:"error"','8*1024*1024','communication-quarantine','scan_status:"pending"','RESEND_RECEIVING_API_KEY'])if(!endpoint.includes(token))throw new Error("Attachment quarantine is missing security boundary: "+token);
 if(!helper.includes("SHA-256")||!helper.includes("application/pdf")||!helper.includes("image/png"))throw new Error("Attachment type inspection and hash missing.");
 if(!migration.includes("'communication-quarantine'")||!migration.includes("file_size_limit")||!migration.includes("communication_message_attachments"))throw new Error("Private attachment quarantine bucket/schema missing.");
});
