import { Image, decode } from "jsr:@matmen/imagescript@4.4.2";
import {
  inspectRecipientPortraitBytes,
  PORTRAIT_MAX_PIXELS,
  PORTRAIT_MAX_BYTES,
  PORTRAIT_MIN_DIMENSION,
} from "./recipient-portrait.ts";

export const PORTRAIT_DERIVATIVE_MAX_EDGE = 2400;
export const PORTRAIT_DERIVATIVE_MAX_BYTES = 6 * 1024 * 1024;

export interface SanitizedPortrait {
  bytes: Uint8Array;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  mimeType: "image/webp";
  checksumSha256: string;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  // Copy into an ArrayBuffer-backed view for the Web Crypto BufferSource type.
  const stableBytes = new Uint8Array(bytes.byteLength);
  stableBytes.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", stableBytes.buffer);
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}

/**
 * Decode and re-encode a single static portrait.
 * Re-encoding into a new WebP file drops source EXIF/XMP/ICC metadata.
 * Animated containers are rejected rather than silently taking one frame.
 */
export async function sanitizeRecipientPortrait(
  source: Uint8Array,
  declaredMimeType: string,
): Promise<SanitizedPortrait> {
  if (source.byteLength > PORTRAIT_MAX_BYTES) {
    throw new Error("The source photo exceeds Rewario's 8 MB limit.");
  }
  const inspection = inspectRecipientPortraitBytes(source, declaredMimeType);
  if (inspection.width * inspection.height > PORTRAIT_MAX_PIXELS) {
    throw new Error("The photo is too large to process safely.");
  }

  const decoded = await decode(source, {
    maxPixels: PORTRAIT_MAX_PIXELS,
    applyOrientation: true,
    applyColorProfile: true,
    gainMap: false,
    threads: 1,
  });
  if (!(decoded instanceof Image)) {
    throw new Error("Animated photos are not accepted. Please upload a still image.");
  }

  const sourceWidth = decoded.width;
  const sourceHeight = decoded.height;
  if (sourceWidth < PORTRAIT_MIN_DIMENSION || sourceHeight < PORTRAIT_MIN_DIMENSION ||
      sourceWidth * sourceHeight > PORTRAIT_MAX_PIXELS) {
    throw new Error("The decoded photo dimensions are outside Rewario's safe limits.");
  }

  const image = decoded;
  if (Math.max(image.width, image.height) > PORTRAIT_DERIVATIVE_MAX_EDGE) {
    if (image.width >= image.height) image.resize({ width: PORTRAIT_DERIVATIVE_MAX_EDGE });
    else image.resize({ height: PORTRAIT_DERIVATIVE_MAX_EDGE });
  }

  // Passing an empty metadata object ensures the derivative contains no
  // inherited EXIF, XMP, ICC or camera/location metadata.
  const bytes = await image.encodeWebP({ quality: 90, metadata: {} });
  if (bytes.byteLength === 0 || bytes.byteLength > PORTRAIT_DERIVATIVE_MAX_BYTES) {
    throw new Error("The sanitised photo could not meet Rewario's output-size limit.");
  }

  return {
    bytes,
    width: image.width,
    height: image.height,
    sourceWidth,
    sourceHeight,
    mimeType: "image/webp",
    checksumSha256: await sha256(bytes),
  };
}
