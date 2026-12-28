Deno.test("communications inbox tables are private and webhook validates signatures before persistence", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261228230000_unified_communications_inbox.sql", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/whatsapp-inbound-webhook/index.ts", import.meta.url));
  if (!migration.includes("ENABLE ROW LEVEL SECURITY")) throw new Error("Communications tables must enable RLS.");
  if (!migration.includes("REVOKE ALL ON public.communication_messages FROM PUBLIC, anon, authenticated")) throw new Error("Browser roles must not access message records.");
  if (!migration.includes("GRANT ALL ON public.communication_messages TO service_role")) throw new Error("Trusted Edge Functions need message write access.");
  const signatureCheck = endpoint.indexOf("verifySignature(raw");
  const parsePayload = endpoint.indexOf("JSON.parse");
  const persist = endpoint.indexOf('from("communication_conversations")');
  if (!(signatureCheck > -1 && signatureCheck < parsePayload && parsePayload < persist)) {
    throw new Error("Webhook must verify the raw-body signature before parsing and persisting.");
  }
  if (!endpoint.includes("META_APP_SECRET") || !endpoint.includes("META_WHATSAPP_VERIFY_TOKEN")) {
    throw new Error("Meta webhook secrets and subscription verification must be required.");
  }
  if (!endpoint.includes('onConflict: "provider_code,provider_message_id"')) {
    throw new Error("Provider message IDs must suppress duplicate webhook deliveries.");
  }
});
