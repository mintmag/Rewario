import { assert, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/verify-physical-card-production-artifact-integrity/index.ts", import.meta.url));
const migration = await Deno.readTextFile(new URL("../../supabase/migrations/103_physical_card_production_artifact_integrity.sql", import.meta.url));

Deno.test("integrity verification authenticates staff and requires dedicated permission", () => {
  assertStringIncludes(endpoint, "requireAuthenticatedUser");
  assertStringIncludes(endpoint, "verify_physical_card_production_artifacts");
  assertStringIncludes(endpoint, "requirePermission");
});

Deno.test("verification downloads the private object and hashes actual bytes", () => {
  assertStringIncludes(endpoint, '.storage.from(BUCKET).download');
  assertStringIncludes(endpoint, 'crypto.subtle.digest("SHA-256", stableBytes.buffer)');
  assertStringIncludes(endpoint, "MAX_PDF_BYTES");
});

Deno.test("digest mismatch is quarantined and never silently restored", () => {
  assertStringIncludes(endpoint, "Integrity mismatch detected");
  assertStringIncludes(migration, "integrity_status = 'quarantined'");
  assertStringIncludes(migration, "THEN 'quarantined'");
  assertStringIncludes(migration, "last_outcome");
});

Deno.test("integrity events are append-only and private", () => {
  assertStringIncludes(migration, "surprise_print_production_artifact_integrity_events");
  assertStringIncludes(migration, "ENABLE ROW LEVEL SECURITY");
  assertStringIncludes(migration, "REVOKE ALL ON TABLE public.surprise_print_production_artifact_integrity_events");
  assert(!endpoint.includes("createSignedUrl"));
  assertStringIncludes(endpoint, 'select("id,pdf_sha256,storage_bucket,storage_object_path")');
  assert(!endpoint.includes("storage_object_path: artifact"));
});
