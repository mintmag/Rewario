/**
 * Trusted production-export contract for Rewario physical signature cards.
 * The PDF is supplied by a separately trusted converter. This module checks
 * the file envelope and converter attestation; it does not pretend to parse
 * or independently prove every PDF object or ICC colour transform.
 */
export interface PhysicalCardProductionExportAttestation {
  pdf_sha256: string;
  approved_revision_sha256: string;
  page_count: number;
  page_order: string[];
  page_width_mm: number;
  page_height_mm: number;
  fold_position_mm: number;
  page_width_mm: number;\n  page_height_mm: number;\n  fold_position_mm: number;
  color_space: string;
  icc_profile_name: string;
  icc_profile_sha256: string;
  output_intent_present: boolean;
  fonts_embedded: boolean;
  vector_artwork: boolean;
  dpi: number;
  bleed_mm: number;
  trim_width_mm: number;
  trim_height_mm: number;
  source_artwork_sha256: string[];
  converter_name: string;
  converter_version: string;
  attestation_hmac_sha256: string;
}
export interface PhysicalCardProductionExportExpected {
  revisionSha256: string;
  trimWidthMm: number;
  trimHeightMm: number;
}
export interface ValidatedPhysicalCardProductionExport {
  pdfSha256: string;
  revisionSha256: string;
  pageCount: 2;
  pageOrder: ["outside", "inside"];
  pageWidthMm: number;
  pageHeightMm: number;
  foldPositionMm: number;
  colorSpace: "CMYK";
  iccProfileName: string;
  iccProfileSha256: string;
  outputIntentPresent: true;
  fontsEmbedded: true;
  vectorArtwork: true;
  dpi: 300;
  bleedMm: 3;
  trimWidthMm: number;
  trimHeightMm: number;
  sourceArtworkSha256: [string, string, string];
  converterName: string;
  converterVersion: string;
  pdfBytes: number;
}
const HASH = /^[a-f0-9]{64}$/i;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
function fail(message: string): never { throw new Error("Production export validation: " + message); }

export async function validatePhysicalCardProductionExport(
  pdf: Uint8Array,
  attestation: PhysicalCardProductionExportAttestation,
  expected: PhysicalCardProductionExportExpected,
  attestationSecret: string,
): Promise<ValidatedPhysicalCardProductionExport> {
  if (!(pdf instanceof Uint8Array) || pdf.byteLength < 16 || pdf.byteLength > MAX_PDF_BYTES) fail("PDF size is outside the permitted range.");
  const prefix = new TextDecoder().decode(pdf.subarray(0, 8));
  if (!prefix.startsWith("%PDF-1.") || !/[0-9]$/.test(prefix.slice(0, 8))) fail("The uploaded file does not have a supported PDF header.");
  const tail = new TextDecoder().decode(pdf.subarray(Math.max(0, pdf.length - 2048))).trimEnd();
  if (!tail.endsWith("%%EOF")) fail("The PDF end marker is missing or incomplete.");
  if (!attestation || typeof attestation !== "object" || Array.isArray(attestation)) fail("A trusted converter attestation is required.");
  if (typeof attestationSecret !== "string" || attestationSecret.length < 32) fail("The independent converter attestation secret is not configured.");
  if (!HASH.test(attestation.attestation_hmac_sha256 ?? "")) fail("The converter attestation signature is missing.");
  const { attestation_hmac_sha256, ...unsignedAttestation } = attestation;
  const canonicalAttestation = JSON.stringify(unsignedAttestation, Object.keys(unsignedAttestation).sort());
  const hmacKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(attestationSecret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const signatureBytes = await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode(canonicalAttestation));
  const expectedSignature = Array.from(new Uint8Array(signatureBytes), (byte)=>byte.toString(16).padStart(2,"0")).join("");
  if (expectedSignature !== attestation_hmac_sha256.toLowerCase()) fail("The converter attestation signature is invalid.");
  if (!HASH.test(attestation.pdf_sha256 ?? "")) fail("The converter PDF digest is invalid.");
  const stablePdfBytes = new Uint8Array(pdf.byteLength);
  stablePdfBytes.set(pdf);
  const digest = await crypto.subtle.digest("SHA-256", stablePdfBytes.buffer);
  const actualHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (actualHash !== attestation.pdf_sha256.toLowerCase()) fail("The converter digest does not match the uploaded PDF bytes.");
  if (!HASH.test(expected?.revisionSha256 ?? "") || attestation.approved_revision_sha256 !== expected.revisionSha256) {
    fail("The export is not bound to the exact approved revision.");
  }
  if (attestation.page_count !== 2 || !Array.isArray(attestation.page_order) ||
      attestation.page_order.length !== 2 ||
      attestation.page_order[0] !== "outside" || attestation.page_order[1] !== "inside") {
    fail("The PDF must contain exactly two landscape spreads in outside, inside order.");
  }
  if (attestation.color_space !== "CMYK" || attestation.output_intent_present !== true ||
      !HASH.test(attestation.icc_profile_sha256 ?? "") ||
      typeof attestation.icc_profile_name !== "string" ||
      attestation.icc_profile_name.trim().length < 3 || attestation.icc_profile_name.length > 160) {
    fail("A named, hashed CMYK ICC output profile and PDF output intent are required.");
  }
  if (attestation.fonts_embedded !== true || attestation.vector_artwork !== true) {
    fail("All fonts must be embedded and card artwork must remain vector-based.");
  }
  const expectedPageWidth = expected.trimWidthMm * 2 + 6;
  const expectedPageHeight = expected.trimHeightMm + 6;
  if (attestation.dpi !== 300 || attestation.bleed_mm !== 3 ||
      attestation.trim_width_mm !== expected.trimWidthMm ||
      attestation.trim_height_mm !== expected.trimHeightMm ||
      attestation.page_width_mm !== expectedPageWidth ||
      attestation.page_height_mm !== expectedPageHeight ||
      attestation.fold_position_mm !== expected.trimWidthMm + 3) {
    fail("The export resolution, spread dimensions, centre fold, 3 mm bleed or panel trim dimensions do not match the approved print specification.");
  }
  if (!Array.isArray(attestation.source_artwork_sha256) || attestation.source_artwork_sha256.length !== 3 ||
      attestation.source_artwork_sha256.some((value) => typeof value !== "string" || !HASH.test(value))) {
    fail("Three source-artwork SHA-256 digests are required.");
  }
  for (const [value, label, max] of [
    [attestation.converter_name, "converter name", 100],
    [attestation.converter_version, "converter version", 60],
  ] as const) {
    if (typeof value !== "string" || value.trim().length < 2 || value.length > max || value.split("").some((character) => character.charCodeAt(0) < 32)) {
      fail("A valid " + label + " is required.");
    }
  }
  const sourceHashes = attestation.source_artwork_sha256.map((value) => value.toLowerCase());
  return {
    pdfSha256: actualHash,
    revisionSha256: expected.revisionSha256,
    pageCount: 2,
    pageOrder: ["outside", "inside"],
    pageWidthMm: expectedPageWidth,
    pageHeightMm: expectedPageHeight,
    foldPositionMm: expected.trimWidthMm + 3,
    colorSpace: "CMYK",
    iccProfileName: attestation.icc_profile_name.trim(),
    iccProfileSha256: attestation.icc_profile_sha256.toLowerCase(),
    outputIntentPresent: true,
    fontsEmbedded: true,
    vectorArtwork: true,
    dpi: 300,
    bleedMm: 3,
    trimWidthMm: expected.trimWidthMm,
    trimHeightMm: expected.trimHeightMm,
    sourceArtworkSha256: [sourceHashes[0], sourceHashes[1], sourceHashes[2]],
    converterName: attestation.converter_name.trim(),
    converterVersion: attestation.converter_version.trim(),
    pdfBytes: pdf.byteLength,
  };
}
