import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";

Deno.test("portrait moderation endpoint requires permission and does not expose image URLs", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-recipient-portrait-moderation/index.ts", import.meta.url));
  assertStringIncludes(endpoint, '"review_recipient_portraits"');
  assertStringIncludes(endpoint, 'previewAvailable:false');
  assertStringIncludes(endpoint, 'accessGranted:false');
  assertStringIncludes(endpoint, 'processing_status');
  assertEquals(endpoint.includes("createSignedUrl"), false);
  assertEquals(endpoint.includes("storage_path"), false);
});

Deno.test("portrait moderation migration enforces maker-checker and immutable event log", async () => {
  const sql = await Deno.readTextFile(new URL("../../supabase/migrations/096_recipient_portrait_moderation.sql", import.meta.url));
  assertStringIncludes(sql, "v_media.owner_user_id = p_actor_user_id");
  assertStringIncludes(sql, "FOR UPDATE");
  assertStringIncludes(sql, "BEFORE UPDATE OR DELETE");
  assertStringIncludes(sql, "GRANT EXECUTE");
  assertStringIncludes(sql, "TO service_role");
});
