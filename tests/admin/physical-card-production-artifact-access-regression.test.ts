import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/inspect-physical-card-production-artifact/index.ts", import.meta.url));
const migration = await Deno.readTextFile(new URL("../../supabase/migrations/102_physical_card_production_artifact_access_audit.sql", import.meta.url));

Deno.test("production artifact inspection requires authenticated staff permission", () => {
  assertStringIncludes(endpoint, "requireAuthenticatedUser");
  assertStringIncludes(endpoint, "requirePermission");
  assertStringIncludes(endpoint, "view_physical_card_production_artifacts");
  assertStringIncludes(endpoint, "inspect_physical_card_production_artifact");
});

Deno.test("inspection never returns storage paths, signed URLs or PDF bytes", () => {
  assert(!endpoint.includes("createSignedUrl"));
  assert(!endpoint.includes("download("));
  assert(!endpoint.includes("storage_object_path"));
  assertStringIncludes(endpoint, "pdf_download_available: false");
});

Deno.test("database inspection logs access and returns a restricted metadata projection", () => {
  assertStringIncludes(migration, "surprise_print_production_artifact_access_events");
  assertStringIncludes(migration, "'metadata_viewed'");
  assertStringIncludes(migration, "p_staff_user_id");
  assertStringIncludes(migration, "'pdf_download_available', false");
  assert(!migration.includes("'storage_object_path',"));
  assert(!migration.includes("'converter_attestation',"));
});

Deno.test("database RPC is not executable by browser roles", () => {
  assertStringIncludes(migration, "REVOKE ALL ON FUNCTION public.inspect_physical_card_production_artifact");
  assertStringIncludes(migration, "TO service_role");
});
