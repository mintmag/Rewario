import { getSupabaseClient } from "../supabase.js";
import { invokeAuthenticatedFunction } from "./edge-functions.js";

const AUDIO_MAX_BYTES = 25 * 1024 * 1024;
const VIDEO_MAX_BYTES = 100 * 1024 * 1024;
const ALLOWED_MEDIA_TYPES = new Set([
  "audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg",
  "video/webm", "video/mp4", "video/quicktime"
]);

export function getGiftMediaUploadStatus() {
  return Object.freeze({
    status: "private_storage_upload",
    enabled: true,
    maxAudioBytes: AUDIO_MAX_BYTES,
    maxVideoBytes: VIDEO_MAX_BYTES,
    allowedMediaTypes: [...ALLOWED_MEDIA_TYPES]
  });
}

export function validateGiftMediaRecording(blob) {
  if (!(blob instanceof Blob) || blob.size <= 0) {
    throw new TypeError("Choose a non-empty voice or video recording.");
  }
  const type = String(blob.type || "").split(";")[0].toLowerCase();
  if (!ALLOWED_MEDIA_TYPES.has(type)) {
    throw new TypeError("This recording format is not supported by Rewario.");
  }
  const maxBytes = type.startsWith("audio/") ? AUDIO_MAX_BYTES : VIDEO_MAX_BYTES;
  if (blob.size > maxBytes) {
    throw new TypeError(type.startsWith("audio/")
      ? "Voice messages must be no larger than 25 MB."
      : "Video messages must be no larger than 100 MB.");
  }
  return Object.freeze({
    size: blob.size,
    mediaType: type.startsWith("audio/") ? "audio" : "video",
    mimeType: type
  });
}

export async function uploadGiftMediaRecording(blob, giftId, options = {}) {
  const file = validateGiftMediaRecording(blob);
  if (typeof giftId !== "string" || !/^[0-9a-f-]{36}$/i.test(giftId)) {
    throw new TypeError("A valid gift reference is required.");
  }
  if (options.sharingConsent !== true) {
    throw new TypeError("Please confirm that you have permission to share this recording.");
  }

  const client = getSupabaseClient();
  const { data: sessionData, error: sessionError } = await client.auth.getSession();
  const accessToken = sessionData?.session?.access_token;
  if (sessionError || !accessToken) {
    throw new Error("Please sign in again before adding your recording.");
  }

  const extension = file.mimeType === "audio/mpeg" ? "mp3"
    : file.mimeType.includes("mp4")
      ? (file.mediaType === "audio" ? "m4a" : "mp4")
      : file.mimeType.includes("ogg") ? "ogg"
      : file.mimeType.includes("quicktime") ? "mov" : "webm";
  const fileName = `rewario-${file.mediaType}-message.${extension}`;

  const upload = await invokeAuthenticatedFunction("upload-gift-media", {
    action: "create",
    gift_id: giftId,
    mime_type: file.mimeType,
    size_bytes: file.size,
    file_name: fileName,
    sharing_consent: true
  });
  if (!upload?.bucket || !upload?.path || !upload?.upload_token ||
      !upload?.confirmation_token || !upload?.media_id) {
    throw new Error("Your recording could not be prepared for upload.");
  }

  const stored = await client.storage.from(upload.bucket).uploadToSignedUrl(
    upload.path,
    upload.upload_token,
    blob,
    { contentType: file.mimeType, upsert: false }
  );
  if (stored.error) {
    throw new Error("Your recording could not be uploaded. Please try again.");
  }

  const completed = await invokeAuthenticatedFunction("upload-gift-media", {
    action: "complete",
    media_id: upload.media_id,
    confirmation_token: upload.confirmation_token
  });
  return completed;
}


export async function uploadServiceMediaRecording(blob, contextType, contextId, options = {}) {
  const file = validateGiftMediaRecording(blob);
  if (!["physical_surprise", "corporate_gift"].includes(contextType) ||
      typeof contextId !== "string" || !/^[0-9a-f-]{36}$/i.test(contextId)) {
    throw new TypeError("A valid gift destination is required.");
  }
  if (options.sharingConsent !== true) {
    throw new TypeError("Please confirm that you have permission to share this recording.");
  }

  const client = getSupabaseClient();
  const { data: sessionData, error: sessionError } = await client.auth.getSession();
  if (sessionError || !sessionData?.session?.access_token) {
    throw new Error("Please sign in again before adding your recording.");
  }

  const extension = file.mimeType === "audio/mpeg" ? "mp3"
    : file.mimeType.includes("mp4")
      ? (file.mediaType === "audio" ? "m4a" : "mp4")
      : file.mimeType.includes("ogg") ? "ogg"
      : file.mimeType.includes("quicktime") ? "mov" : "webm";
  const fileName = `rewario-${file.mediaType}-message.${extension}`;

  const upload = await invokeAuthenticatedFunction("upload-service-media", {
    action: "create",
    context_type: contextType,
    context_id: contextId,
    mime_type: file.mimeType,
    size_bytes: file.size,
    file_name: fileName,
    sharing_consent: true,
  });
  if (!upload?.bucket || !upload?.path || !upload?.upload_token ||
      !upload?.confirmation_token || !upload?.media_id) {
    throw new Error("Your recording could not be prepared for upload.");
  }

  const stored = await client.storage.from(upload.bucket).uploadToSignedUrl(
    upload.path,
    upload.upload_token,
    blob,
    { contentType: file.mimeType, upsert: false },
  );
  if (stored.error) throw new Error("Your recording could not be uploaded. Please try again.");

  return invokeAuthenticatedFunction("upload-service-media", {
    action: "complete",
    media_id: upload.media_id,
    confirmation_token: upload.confirmation_token,
  });
}


const PORTRAIT_MAX_BYTES = 8 * 1024 * 1024;
const PORTRAIT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function uploadRecipientPortrait(file, contextType, contextId, options = {}) {
  if (!(file instanceof File) || !PORTRAIT_TYPES.has(file.type) ||
      file.size <= 0 || file.size > PORTRAIT_MAX_BYTES) {
    throw new TypeError("Choose a valid JPEG, PNG or WebP photo no larger than 8 MB.");
  }
  if (!["digital_gift", "physical_surprise"].includes(contextType) ||
      typeof contextId !== "string" || !/^[0-9a-f-]{36}$/i.test(contextId)) {
    throw new TypeError("A valid gift or card order is required for the photo.");
  }
  if (options.permissionConsent !== true) {
    throw new TypeError("Please confirm that you have permission to use this person's photo.");
  }
  const client = getSupabaseClient();
  const { data: sessionData, error: sessionError } = await client.auth.getSession();
  if (sessionError || !sessionData?.session?.access_token) {
    throw new Error("Please sign in again before adding the recipient photo.");
  }
  const style = ["framed", "circle", "editorial"].includes(options.presentationStyle)
    ? options.presentationStyle : "framed";
  const extension = file.type === "image/jpeg" ? "jpg" : file.type === "image/png" ? "png" : "webp";
  const prepared = await invokeAuthenticatedFunction("upload-recipient-portrait", {
    action: "create",
    context_type: contextType,
    context_id: contextId,
    mime_type: file.type,
    size_bytes: file.size,
    file_name: "rewario-recipient-portrait." + extension,
    presentation_style: style,
    permission_consent: true,
  });
  if (!prepared?.bucket || !prepared?.path || !prepared?.upload_token ||
      !prepared?.confirmation_token || !prepared?.media_id) {
    throw new Error("The secure photo upload could not be prepared.");
  }
  const stored = await client.storage.from(prepared.bucket).uploadToSignedUrl(
    prepared.path, prepared.upload_token, file,
    { contentType: file.type, upsert: false },
  );
  if (stored.error) throw new Error("The recipient photo could not be uploaded. Please try again.");
  return invokeAuthenticatedFunction("upload-recipient-portrait", {
    action: "complete",
    media_id: prepared.media_id,
    confirmation_token: prepared.confirmation_token,
  });
}
