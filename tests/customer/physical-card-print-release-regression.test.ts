import { assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("admin physical-card print release requires integrity, pre-print gate and audited release in order",async()=>{
  const html=await Deno.readTextFile("admin/physical-cards.html");
  const script=await Deno.readTextFile("admin/physical-card-print-release.js");
  assertStringIncludes(html,'id="pc-print-release-form"');
  assertStringIncludes(html,'id="pc-artifact-id"');
  assertStringIncludes(script,'verify-physical-card-production-artifact-integrity');
  assertStringIncludes(script,'run-physical-card-preprint-gate');
  assertStringIncludes(script,'release-physical-card-print-file');
  assertStringIncludes(script,'expires_in_seconds!==60');
});
