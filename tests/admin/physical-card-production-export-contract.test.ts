import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  validatePhysicalCardProductionExport,
  type PhysicalCardProductionExportAttestation,
} from "../../supabase/functions/_shared/physical-card-production-export.ts";

const secret = "rewario-test-only-attestation-secret-32-bytes";
const revision = "a".repeat(64);
const sourceHash = "b".repeat(64);
const pdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF");

async function sha256(bytes: Uint8Array): Promise<string> {
  const stableBytes = new Uint8Array(bytes.byteLength);\n  stableBytes.set(bytes);\n  const digest = await crypto.subtle.digest("SHA-256", stableBytes.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sign(attestation: Omit<PhysicalCardProductionExportAttestation, "attestation_hmac_sha256">) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(
    JSON.stringify(attestation, Object.keys(attestation).sort()),
  ));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fixture(): Promise<PhysicalCardProductionExportAttestation> {
  const unsigned = {
    pdf_sha256: await sha256(pdf),
    approved_revision_sha256: revision,
    page_count: 2,
    page_order: ["outside", "inside"],
    page_width_mm: 206,
    page_height_mm: 156,
    fold_position_mm: 103,
    color_space: "CMYK",
    icc_profile_name: "Test press profile",
    icc_profile_sha256: "c".repeat(64),
    output_intent_present: true,
    fonts_embedded: true,
    vector_artwork: true,
    dpi: 300,
    bleed_mm: 3,
    trim_width_mm: 100,
    trim_height_mm: 150,
    source_artwork_sha256: [sourceHash, sourceHash, sourceHash],
    converter_name: "Rewario test converter",
    converter_version: "1.0.0",
  };
  return { ...unsigned, attestation_hmac_sha256: await sign(unsigned) };
}

Deno.test("physical-card production export accepts a correctly signed two-spread PDF contract", async () => {
  const result = await validatePhysicalCardProductionExport(
    pdf, await fixture(), { revisionSha256: revision, trimWidthMm: 100, trimHeightMm: 150 }, secret,
  );
  assertEquals(result.pageOrder, ["outside", "inside"]);
  assertEquals(result.pageWidthMm, 206);
  assertEquals(result.pageHeightMm, 156);
  assertEquals(result.foldPositionMm, 103);
  assertEquals(result.dpi, 300);
  assertEquals(result.bleedMm, 3);
});

Deno.test("physical-card production export rejects PDF bytes changed after converter signing", async () => {
  const attestation = await fixture();
  const changed = new TextEncoder().encode("%PDF-1.7\nchanged\n%%EOF");
  await assertRejects(
    () => validatePhysicalCardProductionExport(
      changed, attestation, { revisionSha256: revision, trimWidthMm: 100, trimHeightMm: 150 }, secret,
    ),
    Error,
    "digest does not match",
  );
});

Deno.test("physical-card production export rejects an invalid signature", async () => {
  const attestation = await fixture();
  attestation.attestation_hmac_sha256 = "0".repeat(64);
  await assertRejects(
    () => validatePhysicalCardProductionExport(
      pdf, attestation, { revisionSha256: revision, trimWidthMm: 100, trimHeightMm: 150 }, secret,
    ),
    Error,
    "signature is invalid",
  );
});

Deno.test("physical-card production export rejects a three-face page model", async () => {
  const valid = await fixture();
  const { attestation_hmac_sha256: _signature, ...unsigned } = valid;
  const invalid = { ...unsigned, page_count: 3, page_order: ["front", "inside", "back"] };
  const attestation = { ...invalid, attestation_hmac_sha256: await sign(invalid) };
  await assertRejects(
    () => validatePhysicalCardProductionExport(
      pdf, attestation, { revisionSha256: revision, trimWidthMm: 100, trimHeightMm: 150 }, secret,
    ),
    Error,
    "exactly two landscape spreads",
  );
});
