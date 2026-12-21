/**
 * Rewario Gift media upload boundary.
 * Local capture is separate from secure upload. Upload stays disabled until
 * private storage, consent, retention and media-safety controls are ready.
 */
const MAX_RECORDING_BYTES = 25 * 1024 * 1024;
const ALLOWED_MEDIA_TYPES = new Set([
  "audio/webm", "audio/ogg", "audio/mp4", "video/webm", "video/mp4"
]);

export function getGiftMediaUploadStatus() {
  return Object.freeze({
    status: "awaiting_secure_storage",
    enabled: false,
    maxBytes: MAX_RECORDING_BYTES,
    allowedMediaTypes: [...ALLOWED_MEDIA_TYPES]
  });
}

export function validateGiftMediaRecording(blob) {
  if (!(blob instanceof Blob) || blob.size <= 0 || blob.size > MAX_RECORDING_BYTES) {
    throw new TypeError("The recording must be non-empty and no larger than 25 MB.");
  }
  const type = String(blob.type || "").split(";")[0].toLowerCase();
  if (!ALLOWED_MEDIA_TYPES.has(type)) {
    throw new TypeError("This recording format is not supported for Rewario Gifts.");
  }
  return Object.freeze({ size: blob.size, mediaType: type });
}

export async function uploadGiftMediaRecording(blob) {
  validateGiftMediaRecording(blob);
  const error = new Error(
    "Secure gift-media upload is not available yet. Your recording has not been uploaded or attached to the gift."
  );
  error.code = "GIFT_MEDIA_STORAGE_NOT_CONFIGURED";
  error.status = "unavailable";
  throw error;
}
