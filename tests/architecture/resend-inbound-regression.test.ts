Deno.test("Resend inbound webhook verifies Svix signature before parsing and persistence", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/resend-inbound-webhook/index.ts", import.meta.url));
  const signature = endpoint.indexOf("verifyResendWebhookSignature(raw");
  const parse = endpoint.indexOf("JSON.parse(raw)");
  const persist = endpoint.indexOf('from("communication_provider_events")');
  if (!(signature > -1 && signature < parse && parse < persist)) throw new Error("Raw Svix signature must be checked before parsing or persistence.");
  if (!endpoint.includes("RESEND_WEBHOOK_SECRET") || !endpoint.includes("RESEND_RECEIVING_API_KEY") ||
      !endpoint.includes("/emails/receiving/") || !endpoint.includes("MAX_RECEIVED_EMAIL_BYTES")) {
    throw new Error("Inbound email must use configured Resend verification and bounded content retrieval.");
  }
  if (endpoint.includes("linked_user_id") || endpoint.includes("auth.users") || endpoint.includes("phone_confirmed_at")) {
    throw new Error("Inbound email must never automatically link a sender to a Rewario account.");
  }
  if (!endpoint.includes("email_thread_key") || !endpoint.includes("email_message_id") ||
      !endpoint.includes("onConflict: \"provider_code,provider_message_id\"")) {
    throw new Error("Email message deduplication and thread metadata must be persisted.");
  }
});
Deno.test("Resend inbound migration keeps message content private and adds thread uniqueness", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261229030000_resend_inbound_email_threads.sql", import.meta.url));
  const schema = await Deno.readTextFile(new URL("../../supabase/migrations/20261228230000_unified_communications_inbox.sql", import.meta.url));
  if (!migration.includes("communication_conversations_provider_thread_unique") ||
      !migration.includes("email_references text[]") ||
      !schema.includes("REVOKE ALL ON public.communication_messages FROM PUBLIC, anon, authenticated")) {
    throw new Error("Email threading must preserve provider uniqueness and browser-role privacy.");
  }
});
