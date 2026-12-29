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
  if (inbox.includes(".update(") || inbox.includes("admin_match_communication_customer_atomic")) {
    throw new Error("The read-only inbox must not mutate or verify customer identity.");
  }
});

Deno.test("communications customer matching requires a confirmed WhatsApp account phone and leaves an immutable audit", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261229020000_verified_communications_customer_matching.sql", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-identity-match/index.ts", import.meta.url));
  const inbox = await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-inbox/index.ts", import.meta.url));
  const supportUi = await Deno.readTextFile(new URL("../../admin/support/support.js", import.meta.url));
  if (!migration.includes("phone_confirmed_at IS NOT NULL") ||
      !migration.includes("v_conversation.external_contact_id") ||
      !migration.includes("v_conversation.channel <> 'whatsapp'") ||
      !migration.includes("v_conversation.provider_code <> 'meta_whatsapp'")) {
    throw new Error("Only the provider's WhatsApp sender ID may match an Auth-confirmed phone.");
  }
  if (migration.includes("profiles.phone_e164") || migration.includes("contact_display_name")) {
    throw new Error("Editable profile phone or provider display name must never establish identity.");
  }
  if (!migration.includes("communication_identity_link_events_append_only") ||
      !migration.includes("identity_verification_method") ||
      !migration.includes("verified_contact_hash")) {
    throw new Error("Every identity link must retain immutable verification evidence.");
  }
  if (!endpoint.includes("requireAuthenticatedUser") ||
      !endpoint.includes("admin_match_communication_customer_atomic") ||
      !endpoint.includes("requireRateLimit")) {
    throw new Error("Identity matching must authenticate, rate-limit and use the atomic server-side verifier.");
  }
  if (!inbox.includes("identity_verified_at") || !inbox.includes("linked_user_id") ||
      !inbox.includes("identity_linked:Boolean(linked_user_id)") ||
      !inbox.includes("provider_account_id,external_contact_id,...safeConversation")) {
    throw new Error("The staff inbox must show verified identity while withholding raw provider routing IDs.");
  }
  if (!supportUi.includes("admin-communications-identity-match") ||
      !supportUi.includes("window.confirm") ||
      !supportUi.includes("No account will be linked unless the confirmed numbers match.")) {
    throw new Error("Staff must explicitly confirm a verified identity check.");
  }
});

Deno.test("communications inbox hides another agent's individual assignment", async () => {
  const inbox = await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-inbox/index.ts", import.meta.url));
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261229020000_verified_communications_customer_matching.sql", import.meta.url));
  if (!inbox.includes("assigned_user_id.eq.") ||
      !inbox.includes("assigned_user_id.is.null") ||
      !inbox.includes('member_role === "team_lead"')) {
    throw new Error("Only the assigned agent, team queue members, and team leads may see a conversation.");
  }
  if (!migration.includes("a.assigned_user_id=p_actor_user_id") ||
      !migration.includes("a.assigned_user_id IS NULL AND m.user_id IS NOT NULL") ||
      !migration.includes("m.member_role='team_lead'")) {
    throw new Error("Identity verification must apply the same individual-assignment boundary as the inbox.");
  }
});

Deno.test("communications identity matching refuses automatic relinking after prior verification evidence", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261229020000_verified_communications_customer_matching.sql", import.meta.url));
  if (!migration.includes("v_conversation.linked_user_id IS NULL AND v_conversation.identity_verified_at IS NOT NULL") ||
      !migration.includes("historical identity evidence and requires manual review")) {
    throw new Error("A conversation with historical identity evidence must not silently attach to a different account.");
  }
});
