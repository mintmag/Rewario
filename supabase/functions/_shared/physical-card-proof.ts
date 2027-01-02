/**
 * Rewario — physical card print-proof geometry and content contract.
 * Renderer-agnostic validation for trusted print specifications.
 */
export type PhysicalCardProofSide = "front" | "inside" | "back";
export interface PhysicalCardPrintSpecification {
  widthMm: number; heightMm: number; bleedRequired: boolean; safeMarginMm: number; dpi?: number;
}
export interface PhysicalCardProofGeometry {
  dpi: number; trimWidthMm: number; trimHeightMm: number; bleedMm: number;
  safeMarginMm: number; canvasWidthMm: number; canvasHeightMm: number;
  canvasWidthPx: number; canvasHeightPx: number;
  trimBoxPx: { x: number; y: number; width: number; height: number };
  safeBoxPx: { x: number; y: number; width: number; height: number };
}
export interface PhysicalCardProofContent {
  side: PhysicalCardProofSide; message?: string | null; dedication?: string | null; senderDisplayName?: string | null;
  recipientDisplayName?: string | null; title?: string | null; portraitRequired?: boolean;
  portraitApproved?: boolean; portraitSanitised?: boolean;
}
const MM_PER_INCH = 25.4;
const DEFAULT_DPI = 300;
const MAX_TEXT_LENGTH = 5000;
export const SIGNATURE_CARD_ARTWORK_WIDTH = 600;
export const SIGNATURE_CARD_ARTWORK_HEIGHT = 840;
export const SIGNATURE_CARD_ASPECT_RATIO = 5 / 7;
const CARD_ASPECT_RATIO_TOLERANCE = 0.015;
function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Invalid print proof " + label + ".");
  return value;
}
function boundedText(value: unknown, label: string, max = 500): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new Error("Invalid print proof " + label + ".");
  const normalized = value.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (normalized.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(normalized)) {
    throw new Error("Print proof " + label + " exceeds the permitted content limits.");
  }
  return normalized;
}
export function buildPhysicalCardProofGeometry(specification: PhysicalCardPrintSpecification): PhysicalCardProofGeometry {
  const width = finiteNumber(specification.widthMm, "trim width");
  const height = finiteNumber(specification.heightMm, "trim height");
  const safe = finiteNumber(specification.safeMarginMm, "safe margin");
  const dpi = specification.dpi === undefined ? DEFAULT_DPI : finiteNumber(specification.dpi, "DPI");
  const bleed = specification.bleedRequired ? 3 : 0;
  if (width < 30 || width > 1000 || height < 30 || height > 1000) throw new Error("Card trim dimensions must be between 30 mm and 1000 mm.");
  const trimAspectRatio = width / height;
  if (Math.abs(trimAspectRatio - SIGNATURE_CARD_ASPECT_RATIO) > CARD_ASPECT_RATIO_TOLERANCE) {
    throw new Error("The confirmed print trim must match the Rewario 5:7 portrait card artwork. Stretching or cropping is not permitted.");
  }
  if (safe < 0 || safe > 25 || safe * 2 >= Math.min(width, height)) throw new Error("The print safe margin is outside the permitted range.");
  if (dpi < 150 || dpi > 600 || !Number.isInteger(dpi)) throw new Error("Print proof resolution must be an integer between 150 and 600 DPI.");
  const canvasWidthMm = width + bleed * 2, canvasHeightMm = height + bleed * 2;
  const toPx = (mm: number) => Math.round(mm / MM_PER_INCH * dpi);
  const bleedPx = toPx(bleed), safePx = toPx(safe);
  return {
    dpi, trimWidthMm: width, trimHeightMm: height, bleedMm: bleed, safeMarginMm: safe,
    canvasWidthMm, canvasHeightMm, canvasWidthPx: toPx(canvasWidthMm), canvasHeightPx: toPx(canvasHeightMm),
    trimBoxPx: { x: bleedPx, y: bleedPx, width: toPx(width), height: toPx(height) },
    safeBoxPx: { x: bleedPx + safePx, y: bleedPx + safePx, width: toPx(width) - safePx * 2, height: toPx(height) - safePx * 2 },
  };
}
export function calculateProportionalArtworkFit(sourceWidth: number, sourceHeight: number, targetWidth: number, targetHeight: number) {
  for (const [value, label] of [[sourceWidth, "source width"], [sourceHeight, "source height"], [targetWidth, "target width"], [targetHeight, "target height"]] as const) {
    if (!Number.isFinite(value) || value <= 0) throw new Error("Invalid artwork " + label + ".");
  }
  const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const width = sourceWidth * scale, height = sourceHeight * scale;
  return { x: (targetWidth - width) / 2, y: (targetHeight - height) / 2, width, height, scale, preservesAspectRatio: true as const };
}
export function validatePhysicalCardProofContent(value: PhysicalCardProofContent): PhysicalCardProofContent {
  if (!["front", "inside", "back"].includes(value.side)) throw new Error("Unsupported physical card proof side.");
  const message = boundedText(value.message, "message", MAX_TEXT_LENGTH);
  const dedication = boundedText(value.dedication, "dedication", 500);
  const title = boundedText(value.title, "title", 160);
  const senderDisplayName = boundedText(value.senderDisplayName, "sender name", 120);
  const recipientDisplayName = boundedText(value.recipientDisplayName, "recipient name", 120);
  if (value.portraitRequired === true && (value.portraitApproved !== true || value.portraitSanitised !== true)) {
    throw new Error("A recipient portrait must be approved and sanitised before proof generation.");
  }
  return {
    side: value.side, message, dedication, title, senderDisplayName, recipientDisplayName,
    portraitRequired: value.portraitRequired === true,
    portraitApproved: value.portraitApproved === true,
    portraitSanitised: value.portraitSanitised === true,
  };
}
