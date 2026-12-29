Deno.test("Unified channel preference governance separates support and marketing and suppresses email replies",async()=>{
 const migration=await Deno.readTextFile(new URL("../../supabase/migrations/20261229070000_communication_channel_consent_governance.sql",import.meta.url));
 const email=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-email-reply/index.ts",import.meta.url));
 const whatsapp=await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-whatsapp-reply/index.ts",import.meta.url));
 const webhook=await Deno.readTextFile(new URL("../../supabase/functions/whatsapp-inbound-webhook/index.ts",import.meta.url));
 for(const token of ["communication_channel_preferences","communication_channel_preference_events","purpose IN ('support','marketing')","append_only","REVOKE ALL","record_communication_channel_preference","pg_advisory_xact_lock","event_key=p_event_key"])if(!migration.includes(token))throw new Error("Unified consent schema missing "+token);
 if(!email.includes('eq("purpose","support")')||!email.includes('preference.data?.preference_status==="opted_out"'))throw new Error("Email support replies must fail closed on support opt-out.");
 if(!whatsapp.includes("communication_channel_preferences")||!whatsapp.includes('eq("purpose","support")'))throw new Error("WhatsApp replies must use the unified support preference ledger.");
 if(!webhook.includes('record_communication_channel_preference')||!webhook.includes('p_event_source: "customer_message"'))throw new Error("Signed WhatsApp customer commands must update the unified ledger.");
 if(email.indexOf('preference.data?.preference_status==="opted_out"')>email.indexOf("fetch("))throw new Error("Email suppression must occur before provider delivery.");
});
