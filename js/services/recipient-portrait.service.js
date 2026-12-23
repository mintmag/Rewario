const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_BYTES = 8 * 1024 * 1024;
const MIN_DIMENSION = 320;
const PRINT_RECOMMENDED_SHORT_EDGE = 1200;

export async function inspectRecipientPortrait(file) {
  if (!(file instanceof File)) throw new TypeError("Choose a photo from your device.");
  if (!ALLOWED_TYPES.has(file.type)) throw new TypeError("Choose a JPEG, PNG or WebP photo.");
  if (file.size <= 0 || file.size > MAX_BYTES) throw new RangeError("The photo must be smaller than 8 MB.");
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new TypeError("This photo could not be opened. Choose another image."); }
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    if (!width || !height || width < MIN_DIMENSION || height < MIN_DIMENSION) {
      throw new RangeError("Choose a clear photo at least 320 × 320 pixels.");
    }
    return Object.freeze({
      file,
      width,
      height,
      size: file.size,
      printRecommended: Math.min(width, height) >= PRINT_RECOMMENDED_SHORT_EDGE,
      previewUrl: URL.createObjectURL(file),
    });
  } finally {
    bitmap.close?.();
  }
}

export function releaseRecipientPortrait(portrait) {
  if (portrait?.previewUrl) URL.revokeObjectURL(portrait.previewUrl);
}
