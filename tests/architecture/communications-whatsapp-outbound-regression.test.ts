Deno.test("WhatsApp support reply endpoint is human-approved, assignment-scoped, template-allowlisted and service-window limited",async()=>{
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-whatsapp-reply/index.ts",import.meta.url));
 const adapter=await Deno.readTextFile(new URL("../../supabase/functions/_shared/notification-providers/meta-whatsapp.ts",import.meta.url));
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/20261229050000_communications_whatsapp_outbound.sql",import.meta.url));
 for(const token of ["manage_support_tickets","communication_conversation_assignments","META_WHATSAPP_SUPPORT_TEMPLATES","MAX_SERVICE_WINDOW_MS","reply_status:\"sending\"","send_uncertain","send_accepted"])if(!endpoint.includes(token))throw new Error("WhatsApp reply is missing required control: "+token);
 if(!adapter.includes("type: \"template\"")||adapter.includes("type: \"text\""))throw new Error("WhatsApp adapter must remain template-only.");
 if(!migration.includes("communication_outbound_whatsapp_events_append_only")||!migration.includes("REVOKE ALL ON public.communication_outbound_whatsapp_replies FROM PUBLIC, anon, authenticated"))throw new Error("WhatsApp audit schema is not private and append-only.");
});
Deno.test("WhatsApp status webhook reconciles support send outcomes",async()=>{
 const webhook=await Deno.readTextFile(new URL("../../supabase/functions/recipient-notification-provider-webhooks/index.ts",import.meta.url));
 if(!webhook.includes("communication_outbound_whatsapp_replies")||!webhook.includes("provider_event_id")||!webhook.includes("reply_status"))throw new Error("Meta delivery callbacks must update the communications reply lifecycle.");
});
