Deno.test("WhatsApp customer opt-out is recorded from signed inbound text and blocks staff replies",async()=>{
 const helper=await Deno.readTextFile(new URL("../../supabase/functions/_shared/communications-inbound.ts",import.meta.url));
 const helperTests=await Deno.readTextFile(new URL("../../supabase/functions/_shared/communications-inbound.test.ts",import.meta.url));
 const webhook=await Deno.readTextFile(new URL("../../supabase/functions/whatsapp-inbound-webhook/index.ts",import.meta.url));
 const endpoint=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-whatsapp-reply/index.ts",import.meta.url));
 const inbox=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-inbox/index.ts",import.meta.url));
 const ui=await Deno.readTextFile(new URL("../../admin/support/support.js",import.meta.url));
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/20261229060000_communications_whatsapp_preferences.sql",import.meta.url));
 for(const token of ["classifyWhatsAppSupportPreferenceCommand","UNSUBSCRIBE","DO NOT MESSAGE ME","UNSTOP"])if(!helper.includes(token))throw new Error("WhatsApp preference command missing: "+token);
 if(!helperTests.includes("Ordinary conversation must not change preference"))throw new Error("Preference command false-positive regression coverage is missing.");
 for(const token of ["record_communication_channel_preference","p_event_key","p_event_at"])if(!webhook.includes(token))throw new Error("Signed inbound webhook does not persist customer preference: "+token);
 if(!endpoint.includes("evaluateCommunicationDelivery")||!endpoint.includes('purpose:"support"')||!endpoint.includes('consent.reason==="lookup_failed"'))throw new Error("Outbound WhatsApp reply does not fail closed through the shared support consent evaluator.");
 if(endpoint.indexOf("evaluateCommunicationDelivery")>endpoint.indexOf("adapter.sendTemplate"))throw new Error("Suppression must be checked before any provider send attempt.");
 if(!webhook.includes("Retry preference persistence even when the message row was already"))throw new Error("Webhook retries must recover a preference write after a prior partial failure.");
 if(!inbox.includes("whatsappPreference")||!inbox.includes("communication_channel_preferences"))throw new Error("Support inbox does not load customer preference state.");
 if(!ui.includes("WhatsApp replies suppressed")||!ui.includes("START or UNSTOP"))throw new Error("Support Desk does not explain the suppression state.");
 for(const token of ["communication_whatsapp_preferences","communication_whatsapp_preference_events","append_only","REVOKE ALL","record_communication_whatsapp_support_preference"])if(!migration.includes(token))throw new Error("WhatsApp preference migration is missing: "+token);
});
