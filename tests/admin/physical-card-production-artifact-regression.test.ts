import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string) => Deno.readTextFile(new URL(path, ROOT));

Deno.test("production export registration requires both approvals and exact latest revision", async () => {
  const sql = await read("supabase/migrations/101_physical_card_production_artifacts.sql");
  for (const token of [
    "v_job.job_status <> 'approved'", "v_job.approval_status <> 'approved'",
    "v_job.approved_content_hash <> p_revision_content_hash",
    "v_revision.sender_review_status <> 'approved'",
    "v_revision.production_review_status <> 'approved'",
    "v_revision.content_hash <> p_revision_content_hash",
    "v_latest IS DISTINCT FROM p_revision_number",
    "v_order.payment_status <> 'paid'", "v_order.includes_physical_card",
    "v_spec.production_ready", "is_temporarily_unavailable",
    "surprise_print_production_artifacts", "REVOKE ALL ON TABLE",
  ]) assertStringIncludes(sql, token);
  assertStringIncludes(sql, "page_count integer NOT NULL CHECK (page_count = 2)");
  assertStringIncludes(sql, "ARRAY['outside','inside']::text[]");
  assertStringIncludes(sql, "p_attestation->>'page_count' IS DISTINCT FROM '2'");
  assertStringIncludes(sql, "p_storage_object_path,2,ARRAY['outside','inside']::text[],'CMYK'");
  assertEquals(sql.includes("job_status = 'queued'"), false);
});

Deno.test("converter callback requires a secret, stores private PDF and never dispatches", async () => {
  const source = await read("supabase/functions/register-physical-card-production-artifact/index.ts");
  for (const token of [
    "REWARIO_PRODUCTION_EXPORT_SECRET", "x-rewario-production-export",
    "rewario-physical-card-production-private", 'public: false',
    'contentType: "application/pdf"', "register_physical_card_production_artifact",
    "print_dispatch_enabled: false",
  ]) assertStringIncludes(source, token);
  assertEquals(/job_status\s*:\s*["']queued["']/.test(source), false);
});

Deno.test("production export validation requires outside and inside spreads, CMYK, ICC, embedded fonts and 300 DPI", async () => {
  const source = await read("supabase/functions/_shared/physical-card-production-export.ts");
  for (const token of [
    'attestation.page_count !== 2', 'attestation.page_order[0] !== "outside"', 'attestation.page_order[1] !== "inside"', 'attestation.color_space !== "CMYK"',
    "attestation.output_intent_present !== true", "attestation.fonts_embedded !== true",
    "attestation.vector_artwork !== true", "attestation.dpi !== 300",
    "attestation.bleed_mm !== 3", "source_artwork_sha256.length !== 3",
  ]) assertStringIncludes(source, token);
});

Deno.test("converter callback disables platform JWT only because it uses its own high-entropy secret", async () => {
  const config = await read("supabase/config.toml");
  assertStringIncludes(config, "[functions.register-physical-card-production-artifact]");
  assertStringIncludes(config, "verify_jwt = false");
  const source = await read("supabase/functions/register-physical-card-production-artifact/index.ts");
  assertStringIncludes(source, "REWARIO_PRODUCTION_EXPORT_SECRET");
  assertStringIncludes(source, "x-rewario-production-export");
});

Deno.test("artifact migration does not grant users access or create a print queue", async () => {
  const sql = await read("supabase/migrations/101_physical_card_production_artifacts.sql");
  assertStringIncludes(sql, "ENABLE ROW LEVEL SECURITY");
  assertStringIncludes(sql, "FROM PUBLIC, anon, authenticated, service_role");
  assertStringIncludes(sql, "GRANT EXECUTE ON FUNCTION public.register_physical_card_production_artifact");
  assertEquals(sql.includes("INSERT INTO public.surprise_print_jobs"), false);
  assertEquals(sql.includes("job_status = 'queued'"), false);
});
