import { validatePhysicalCardProductionExport, type PhysicalCardProductionExportAttestation } from "./physical-card-production-export.ts";

const fakePdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF");
async function hash(bytes: Uint8Array): Promise<string> {
  const stableBytes = new Uint8Array(bytes.byteLength);
  stableBytes.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", stableBytes.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function validAttestation(): Promise<PhysicalCardProductionExportAttestation> {
  return {
    pdf_sha256: await hash(fakePdf),
    approved_revision_sha256: "a".repeat(64),
    page_count: 3, page_order: ["front", "inside", "back"],
    color_space: "CMYK", icc_profile_name: "Configured printer profile",
    icc_profile_sha256: "b".repeat(64), output_intent_present: true,
    fonts_embedded: true, vector_artwork: true, dpi: 300, bleed_mm: 3,
    trim_width_mm: 148, trim_height_mm: 207.2,
    source_artwork_sha256: ["c".repeat(64), "d".repeat(64), "e".repeat(64)],
    converter_name: "Rewario trusted converter", converter_version: "1.0.0",
  };
}
Deno.test("validates trusted three-face CMYK export attestation and exact PDF digest", async () => {
  const result = await validatePhysicalCardProductionExport(fakePdf, await validAttestation(), {
    revisionSha256: "a".repeat(64), trimWidthMm: 148, trimHeightMm: 207.2,
  });
  if (result.colorSpace !== "CMYK" || result.pageCount !== 3 || result.bleedMm !== 3 ||
      result.pdfSha256 !== await hash(fakePdf)) throw new Error("Valid export did not pass.");
});
Deno.test("rejects incorrect page order, RGB, missing ICC and unembedded fonts", async () => {
  const mutations = [
    (a: PhysicalCardProductionExportAttestation) => a.page_order = ["inside", "front", "back"],
    (a: PhysicalCardProductionExportAttestation) => a.color_space = "RGB",
    (a: PhysicalCardProductionExportAttestation) => a.output_intent_present = false,
    (a: PhysicalCardProductionExportAttestation) => a.fonts_embedded = false,
    (a: PhysicalCardProductionExportAttestation) => a.icc_profile_sha256 = "",
    (a: PhysicalCardProductionExportAttestation) => a.vector_artwork = false,
  ];
  for (const mutate of mutations) {
    const attestation = await validAttestation(); mutate(attestation);
    let rejected = false;
    try { await validatePhysicalCardProductionExport(fakePdf, attestation, { revisionSha256: "a".repeat(64), trimWidthMm: 148, trimHeightMm: 207.2 }, "rewario-test-attestation-secret-32-chars"); } catch { rejected = true; }
    if (!rejected) throw new Error("An invalid production attestation was accepted.");
  }
});
Deno.test("rejects changed PDF bytes, wrong revision and invalid print geometry", async () => {
  const attestation = await validAttestation();
  const altered = new TextEncoder().encode("%PDF-1.7\nchanged\n%%EOF");
  const cases = [
    { pdf: altered, attestation, revision: "a".repeat(64), width: 148, height: 207.2 },
    { pdf: fakePdf, attestation, revision: "f".repeat(64), width: 148, height: 207.2 },
    { pdf: fakePdf, attestation, revision: "a".repeat(64), width: 150, height: 207.2 },
  ];
  for (const item of cases) {
    let rejected = false;
    try { await validatePhysicalCardProductionExport(item.pdf, item.attestation, { revisionSha256: item.revision, trimWidthMm: item.width, trimHeightMm: item.height }, "rewario-test-attestation-secret-32-chars"); } catch { rejected = true; }
    if (!rejected) throw new Error("An export with mismatched hash, revision or geometry was accepted.");
  }
});
Deno.test("rejects forged converter attestations", async () => {\n  const attestation = await validAttestation();\n  attestation.color_space = "RGB";\n  let rejected = false;\n  try { await validatePhysicalCardProductionExport(fakePdf, attestation, { revisionSha256: "a".repeat(64), trimWidthMm: 148, trimHeightMm: 207.2 }, "rewario-test-attestation-secret-32-chars"); } catch { rejected = true; }\n  if (!rejected) throw new Error("A modified converter attestation was accepted.");\n});\nDeno.test("rejects malformed or incomplete PDF files", async () => {
  for (const bytes of [new TextEncoder().encode("not a PDF file"), new TextEncoder().encode("%PDF-1.7\nmissing eof")]) {
    let rejected = false;
    try { await validatePhysicalCardProductionExport(bytes, await validAttestation(), { revisionSha256: "a".repeat(64), trimWidthMm: 148, trimHeightMm: 207.2 }); } catch { rejected = true; }
    if (!rejected) throw new Error("Malformed PDF bytes were accepted.");
  }
});
