import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("sender proof review is bound to the latest paid sender-owned revision", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/099_sender_physical_card_proof_review.sql", import.meta.url));
  assertStringIncludes(migration, "v_order.sender_user_id <> p_sender_user_id");
  assertStringIncludes(migration, "v_order.payment_status <> 'paid'");
  assertStringIncludes(migration, "v_latest IS DISTINCT FROM p_revision_number");
  assertStringIncludes(migration, "v_revision.content_hash <> p_content_hash");
  assertStringIncludes(migration, "FOR UPDATE");
  assertStringIncludes(migration, "INSERT INTO public.surprise_print_sender_review_events");
  assertStringIncludes(migration, "public.record_surprise_print_sender_review");
  assertEquals(migration.includes("job_status = 'queued'"), false);
});

Deno.test("sender proof endpoint never dispatches printing", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/review-physical-card-proof/index.ts", import.meta.url));
  assertStringIncludes(endpoint, "createSignedUrl");
  assertStringIncludes(endpoint, "record_surprise_print_sender_review");
  assertStringIncludes(endpoint, "print_dispatch_enabled:false");
  assertEquals(endpoint.includes(".update({job_status"), false);
});
