function expect(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + " missing: " + value);
}

Deno.test("portrait render access is an internal secret-authenticated endpoint", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/issue-recipient-portrait-render-access/index.ts", import.meta.url));
  const config = await Deno.readTextFile(new URL("../../supabase/config.toml", import.meta.url));
  expect(endpoint, "RECIPIENT_PORTRAIT_RENDERER_SECRET", "dedicated worker secret");
  expect(endpoint, "x-rewario-portrait-renderer", "worker authentication header");
  expect(endpoint, "secretMatches", "constant-time digest comparison");
  expect(endpoint, "createSignedUrl", "private short-lived signed access");
  expect(endpoint, "URL_TTL_SECONDS", "bounded URL expiry");
  expect(config, "[functions.issue-recipient-portrait-render-access]\nverify_jwt = false", "internal secret-authenticated endpoint configuration");
  if (endpoint.includes("requireAuthenticatedUser") || endpoint.includes("createSupabaseUserClient")) {
    throw new Error("Internal renderer endpoint must not accept a browser user session as worker authority.");
  }
});

Deno.test("portrait render access checks approval, sanitisation, active attachment, owner and order lifecycle", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/issue-recipient-portrait-render-access/index.ts", import.meta.url));
  const policy = await Deno.readTextFile(new URL("../../supabase/functions/_shared/recipient-portrait-access.ts", import.meta.url));
  for (const fragment of [
    'moderationStatus: asset.moderation_status',
    'privacyStatus: asset.privacy_status',
    'attachment_role", "recipient_portrait"',
    '.eq("is_active", true)',
    'gift.data.sender_user_id !== asset.owner_user_id',
    'order.data.sender_user_id !== asset.owner_user_id',
    'recipient_portrait_access_events',
    'signed_url_expires_at',
  ]) expect(endpoint, fragment, "server-side render access guard");
  expect(policy, 'asset.moderationStatus === "approved"', "moderation approval gate");
  expect(policy, 'asset.processingStatus === "ready"', "sanitisation completion gate");
  expect(policy, 'asset.privacyStatus === "private"', "private storage gate");
  expect(policy, 'purpose === "physical_print_proof"', "physical print proof purpose");
  if (endpoint.includes("storage_path:") || endpoint.includes("bucket: BUCKET")) {
    throw new Error("Renderer API must not return storage object paths or bucket identity.");
  }
});

Deno.test("portrait access audit migration is private and append-only", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/097_recipient_portrait_access_audit.sql", import.meta.url));
  const smoke = await Deno.readTextFile(new URL("../../tests/sql/097_recipient_portrait_access_audit_smoke.sql", import.meta.url));
  expect(migration, "ENABLE ROW LEVEL SECURITY", "RLS");
  expect(migration, "GRANT INSERT ON TABLE public.recipient_portrait_access_events TO service_role", "service-only append");
  expect(migration, "BEFORE UPDATE OR DELETE", "append-only trigger");
  expect(migration, "signed_url_expires_at", "expiry audit field");
  expect(smoke, "has_table_privilege('service_role','public.recipient_portrait_access_events','DELETE')", "service role delete denial");
});
