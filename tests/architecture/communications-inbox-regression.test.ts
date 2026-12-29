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

Deno.test("communications routing is private, unique, audited and server-authorised", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261229010000_communications_conversation_assignment.sql", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-assignment/index.ts", import.meta.url));
  const inbox = await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-inbox/index.ts", import.meta.url));
  const supportUi = await Deno.readTextFile(new URL("../../admin/support/support.js", import.meta.url));
  if (!migration.includes("ENABLE ROW LEVEL SECURITY") ||
      !migration.includes("REVOKE ALL ON public.communication_conversation_assignments FROM PUBLIC,anon,authenticated") ||
      !migration.includes("GRANT EXECUTE ON FUNCTION public.admin_communication_conversation_assign_atomic")) {
    throw new Error("Communications routing records and RPC must remain private to trusted services.");
  }
  if (!migration.includes("uq_communication_conversation_active_assignment") ||
      !migration.includes("communication_conversation_assignment_events") || !migration.includes("communication_assignment_events_append_only")) {
    throw new Error("Conversation assignment must be unique and leave an audit event.");
  }
  if (!migration.includes("v_is_super_admin") || !migration.includes("v_is_team_lead") ||
      !migration.includes("member_role='team_lead'")) {
    throw new Error("Only global Super Admin or the assigned team lead may route a conversation.");
  }
  if (!endpoint.includes("requireAuthenticatedUser") ||
      !endpoint.includes("admin_communication_conversation_assign_atomic")) {
    throw new Error("Assignment endpoint must authenticate and delegate to the atomic database boundary.");
  }
  if (!inbox.includes("communication_conversation_assignments") ||
      !inbox.includes('query.in("id",conversationIds)')) {
    throw new Error("Staff inbox visibility must be limited to explicit conversation assignments.");
  }
  if (!inbox.includes("assignableMembers") || !supportUi.includes("assignedUserId:selectedUser")) {
    throw new Error("Staff assignment must be limited to active members of authorised teams.");
  }
  if (inbox.includes("linked_user_id") || inbox.includes(".update(")) {
    throw new Error("Unverified phone metadata must not be treated as verified account identity.");
  }
});
