/**
 * Rewario — canonical signature-card artwork preflight.
 *
 * This is a source-artwork QA gate, not a print-exporter. It verifies the
 * 600x840 exterior faces and the 1200x840 two-panel landscape interior spread.
 * A passing report never authorises printing: production PDF/CMYK conversion,
 * colour-profile checks, physical stock calibration and approvals remain separate.
 */
export type SignatureArtworkSide = "front" | "inside" | "back";
export interface SignatureArtworkPreflightInput {
  side: SignatureArtworkSide;
  svg: string;
}
export interface SignatureArtworkPreflightReport {
  side: SignatureArtworkSide;
  passed: boolean;
  width: number;
  height: number;
  aspectRatio: number;
  sha256: string;
  byteLength: number;
  dependencies: string[];
  warnings: string[];
  releaseState: "review_only";
  productionReleaseEligible: false;
}
const EXPECTED_ARTBOARDS: Record<SignatureArtworkSide, { width: number; height: number }> = {
  front: { width: 600, height: 840 },
  inside: { width: 1200, height: 840 },
  back: { width: 600, height: 840 },
};
const MAX_BYTES = 512_000;
const EXPECTED_BACK_LOGO = "/assets/images/brand/logo-light.svg";

function reject(message: string): never { throw new Error("Signature artwork preflight: " + message); }

export async function preflightSignatureCardArtwork(
  input: SignatureArtworkPreflightInput,
): Promise<SignatureArtworkPreflightReport> {
  if (!input || !["front", "inside", "back"].includes(input.side)) reject("unsupported card face.");
  if (typeof input.svg !== "string" || input.svg.length === 0) reject("SVG source is empty.");
  const bytes = new TextEncoder().encode(input.svg);
  if (bytes.byteLength > MAX_BYTES) reject("SVG source exceeds 512 KB.");
  const source = input.svg.trim();
  if (!/^<svg(?:\s|>)/i.test(source) || !/<\/svg>\s*$/i.test(source)) reject("a complete SVG root element is required.");
  if (!/xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(source)) reject("the SVG namespace is missing.");
  if (/<!DOCTYPE|<!ENTITY|<script\b|<foreignObject\b|javascript:|\son[a-z]+\s*=/i.test(source)) {
    reject("active content, external entities or event handlers are not permitted.");
  }
  if (/<\?xml-stylesheet|@import|expression\s*\(|behavior\s*:/i.test(source)) reject("external or executable styling is not permitted.");

  const viewBoxMatch = source.match(/\bviewBox=["']\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)\s*["']/i);
  if (!viewBoxMatch) reject("a numeric viewBox is required.");
  const [, x, y, widthText, heightText] = viewBoxMatch;
  const width = Number(widthText), height = Number(heightText);
  const expected = EXPECTED_ARTBOARDS[input.side];
  if (Number(x) !== 0 || Number(y) !== 0 || width !== expected.width || height !== expected.height) {
    reject(input.side === "inside"
      ? "the inside must retain the exact 1200x840 two-panel landscape artboard."
      : "each exterior card face must retain the exact 600x840 portrait artboard.");
  }
  const expectedAspect = expected.width / expected.height;
  if (Math.abs(width / height - expectedAspect) > 0.000001) reject("the canonical artboard aspect ratio has changed.");

  const dependencies: string[] = [];
  const hrefPattern = /\b(?:href|xlink:href)=["']([^"']+)["']/gi;
  for (const match of source.matchAll(hrefPattern)) {
    const href = match[1].trim();
    if (/^data:image\/(?:svg\+xml|png|jpeg|webp);base64,/i.test(href)) continue;
    if (input.side === "back" && href === EXPECTED_BACK_LOGO) {
      dependencies.push("brand-logo: " + EXPECTED_BACK_LOGO);
      continue;
    }
    reject("unapproved linked image or resource detected.");
  }
  if (input.side === "back" && dependencies.length !== 1) reject("the back face must contain exactly one trusted Rewario logo dependency.");
  const cssUrlPattern = /url\(\s*['"]?([^)'"]+)['"]?\s*\)/gi;
  for (const match of source.matchAll(cssUrlPattern)) {
    const target = match[1].trim();
    if (target.startsWith("#") || /^data:image\//i.test(target)) continue;
    reject("CSS references must be internal or embedded data images.");
  }
  if (/https?:\/\/|\/\//i.test(source.replace(/https?:\/\/www\.w3\.org\/2000\/svg/gi, ""))) {
    reject("remote resource references are not permitted.");
  }

  const warnings: string[] = [];
  if (/<filter\b|<fe[A-Z]/.test(source)) warnings.push("SVG filters may render differently in print conversion; verify with the final production renderer.");
  if (/<text\b/.test(source)) warnings.push("Text uses SVG font fallback; final output must embed or outline approved fonts.");
  if (dependencies.length) warnings.push("The back-face logo must be fetched from the trusted brand asset and embedded before rendering.");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    side: input.side, passed: true, width, height, aspectRatio: width / height,
    sha256, byteLength: bytes.byteLength, dependencies, warnings,
    releaseState: "review_only", productionReleaseEligible: false,
  };
}
