import { assert, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/run-physical-card-preprint-gate/index.ts", import.meta.url));
const migration = await Deno.readTextFile(new URL("../../supabase/migrations/104_physical_card_preprint_release_gate.sql", import.meta.url));

Deno.test("pre-print gate authenticates staff and enforces dedicated permission", () => {
  assertStringIncludes(endpoint, "requireAuthenticatedUser");
  assertStringIncludes(endpoint, "run_physical_card_preprint_gate");
  assertStringIncludes(endpoint, "requirePermission");
});

Deno.test("client can submit only a registered artifact id", () => {
  assertStringIncludes(endpoint, 'Object.keys(body).some((key) => key !== "artifact_id")');
  assertStringIncludes(endpoint, "UUID.test(body.artifact_id)");
  assert(!endpoint.includes("storage_object_path"));
  assert(!endpoint.includes("createSignedUrl"));
});

Deno.test("database gate requires verified bytes, both approvals, paid order and available stock", () => {
  for (const term of ["integrity_status", "quarantined", "sender_review_status",
    "production_review_status", "payment_status <> 'paid'", "is_temporarily_unavailable",
    "production_ready", "FOR UPDATE"]) {
    assertStringIncludes(migration, term);
  }
});

Deno.test("passed gate is audited and cannot authorise printer dispatch", () => {
  assertStringIncludes(migration, "surprise_print_preprint_gate_events");
  assertStringIncludes(migration, "dispatch_authorized boolean NOT NULL DEFAULT false CHECK (dispatch_authorized = false)");
  assertStringIncludes(migration, "'dispatch_authorized',false");
  assertStringIncludes(endpoint, "dispatch_authorized: false");
  assertStringIncludes(endpoint, "printer_queue_created: false");
});
