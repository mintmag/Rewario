/**
 * Rewario — recipient portrait server-side file inspection.
 *
 * This module validates image signatures and dimensions without trusting
 * browser MIME metadata. It does not decode/re-encode images or remove EXIF.
 * Files remain quarantined until a trusted image-processing worker performs
 * sanitisation and moderation.
 */
export const PORTRAIT_MAX_BYTES = 8 * 1024 * 1024;
export const PORTRAIT_MIN_DIMENSION = 320;
export const PORTRAIT_MAX_DIMENSION = 12000;
export const PORTRAIT_MAX_PIXELS = 16_000_000;

export type PortraitMime = "image/jpeg" | "image/png" | "image/webp";
export interface PortraitInspection {
  mimeType: PortraitMime;
  extension: "jpg" | "png" | "webp";
  width: number;
  height: number;
}

function fail(message: string): never {
  throw new Error(message);
}

function u16be(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}
function u24le(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}
function u32be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
}

function dimensions(width: number, height: number): { width: number; height: number } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < PORTRAIT_MIN_DIMENSION || height < PORTRAIT_MIN_DIMENSION ||
      width > PORTRAIT_MAX_DIMENSION || height > PORTRAIT_MAX_DIMENSION ||
      width * height > PORTRAIT_MAX_PIXELS) {
    return fail("The image dimensions are outside Rewario's safe portrait limits.");
  }
  return { width, height };
}

function inspectPng(b: Uint8Array): PortraitInspection {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (b.length < 24 || !signature.every((v, i) => b[i] === v) ||
      String.fromCharCode(...b.slice(12, 16)) !== "IHDR") {
    return fail("The uploaded file is not a valid PNG image.");
  }
  const width = u32be(b, 16);
  const height = u32be(b, 20);
  return { mimeType: "image/png", extension: "png", ...dimensions(width, height) };
}

function inspectWebp(b: Uint8Array): PortraitInspection {
  if (b.length < 30 || String.fromCharCode(...b.slice(0, 4)) !== "RIFF" ||
      String.fromCharCode(...b.slice(8, 12)) !== "WEBP") {
    return fail("The uploaded file is not a valid WebP image.");
  }
  const kind = String.fromCharCode(...b.slice(12, 16));
  let width = 0, height = 0;
  if (kind === "VP8X") {
    width = u24le(b, 24) + 1;
    height = u24le(b, 27) + 1;
  } else if (kind === "VP8 " && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    width = u16be(new Uint8Array([b[27], b[26]]), 0) & 0x3fff;
    height = u16be(new Uint8Array([b[29], b[28]]), 0) & 0x3fff;
  } else if (kind === "VP8L" && b[20] === 0x2f) {
    width = 1 + (((b[22] & 0x3f) << 8) | b[21]);
    height = 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6));
  } else {
    return fail("Use a standard WebP image with readable dimensions.");
  }
  return { mimeType: "image/webp", extension: "webp", ...dimensions(width, height) };
}

function inspectJpeg(b: Uint8Array): PortraitInspection {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) {
    return fail("The uploaded file is not a valid JPEG image.");
  }
  let offset = 2;
  while (offset + 4 < b.length) {
    if (b[offset] !== 0xff) { offset++; continue; }
    while (b[offset] === 0xff) offset++;
    const marker = b[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > b.length) break;
    const length = u16be(b, offset);
    if (length < 2 || offset + length > b.length) break;
    if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
      if (length < 7) break;
      const height = u16be(b, offset + 3);
      const width = u16be(b, offset + 5);
      return { mimeType: "image/jpeg", extension: "jpg", ...dimensions(width, height) };
    }
    offset += length;
  }
  return fail("The JPEG dimensions could not be verified.");
}

export function inspectRecipientPortraitBytes(
  bytes: Uint8Array,
  declaredMimeType: string,
): PortraitInspection {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 24 || bytes.byteLength > PORTRAIT_MAX_BYTES) {
    return fail("The portrait must be a valid image no larger than 8 MB.");
  }
  const declared = declaredMimeType.toLowerCase().split(";")[0].trim();
  let result: PortraitInspection;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) result = inspectJpeg(bytes);
  else if (bytes[0] === 137) result = inspectPng(bytes);
  else if (String.fromCharCode(...bytes.slice(0, 4)) === "RIFF") result = inspectWebp(bytes);
  else return fail("Only genuine JPEG, PNG or WebP photos are accepted.");
  if (declared !== result.mimeType) return fail("The photo content does not match its declared file type.");
  return result;
}
