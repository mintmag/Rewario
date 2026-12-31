
/**
 * Rewario — Shared Media Infrastructure
 *
 * File:
 * supabase/functions/_shared/media.ts
 *
 * Responsibilities:
 * - Define supported media types and categories.
 * - Validate media MIME types and file sizes.
 * - Validate media metadata.
 * - Construct safe storage paths.
 * - Define media visibility and lifecycle states.
 * - Enforce signed URL policy limits.
 * - Sanitize media metadata.
 *
 * This module does not upload, download, or expose files.
 */

export const MEDIA_TYPES = [
  "image",
  "audio",
  "video",
  "document",
] as const;

export type MediaType = (typeof MEDIA_TYPES)[number];

export const MEDIA_CATEGORIES = [
  "gift_image",
  "gift_design",
  "gift_voice_message",
  "gift_video_message",
  "gift_attachment",
  "surprise_card_artwork",
  "surprise_print_file",
  "surprise_product_image",
  "profile_image",
  "corporate_branding",
  "support_attachment",
  "other",
] as const;

export type MediaCategory = (typeof MEDIA_CATEGORIES)[number];

export type MediaVisibility =
  | "private"
  | "recipient_only"
  | "owner_only"
  | "authorized_admin"
  | "public";

export type MediaStatus =
  | "pending_upload"
  | "uploaded"
  | "processing"
  | "scanning"
  | "approved"
  | "rejected"
  | "quarantined"
  | "deleted"
  | "expired";

export type MediaProcessingStatus =
  | "not_started"
  | "pending"
  | "processing"
  | "completed"
  | "failed";

export interface MediaFileInput {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  category: MediaCategory;
}

export interface MediaFileMetadata {
  id: string;
  ownerId: string;
  bucket: string;
  storagePath: string;
  originalFileName: string;
  safeFileName: string;
  mimeType: string;
  mediaType: MediaType;
  category: MediaCategory;
  sizeBytes: number;
  checksumSha256?: string;
  visibility: MediaVisibility;
  status: MediaStatus;
  processingStatus: MediaProcessingStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
}

export interface MediaValidationResult {
  valid: boolean;
  mediaType?: MediaType;
  extension?: string;
  errors: string[];
}

export interface MediaSizeLimit {
  maximumBytes: number;
  description: string;
}

export interface MediaSignedUrlPolicy {
  minimumExpirySeconds: number;
  maximumExpirySeconds: number;
  defaultExpirySeconds: number;
}

export interface MediaProcessingMetadata {
  durationSeconds?: number;
  width?: number;
  height?: number;
  frameRate?: number;
  pageCount?: number;
  thumbnailPath?: string;
}

export class MediaError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code = "MEDIA_ERROR",
    status = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "MediaError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * MIME allowlist.
 *
 * File extensions alone are not sufficient for security.
 * The actual uploaded file content must also be inspected
 * by the storage-processing pipeline.
 */
export const SUPPORTED_MEDIA_MIME_TYPES: Record<
  MediaType,
  readonly string[]
> = {
  image: [
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
  ],
  audio: [
    "audio/mpeg",
    "audio/mp3",
    "audio/mp4",
    "audio/aac",
    "audio/ogg",
    "audio/wav",
    "audio/webm",
    "audio/x-wav",
    "audio/mp4",
  ],
  video: [
    "video/mp4",
    "video/webm",
    "video/quicktime",
  ],
  document: [
    "application/pdf",
  ],
};

/**
 * File extensions allowed for each MIME type.
 */
export const MEDIA_MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",

  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",

  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",

  "application/pdf": "pdf",
};

/**
 * Maximum file sizes by media type.
 *
 * These are application-level defaults.
 * Storage provider limits and subscription limits
 * must also be enforced independently.
 */
export const MEDIA_SIZE_LIMITS: Record<
  MediaType,
  MediaSizeLimit
> = {
  image: {
    maximumBytes: 10 * 1024 * 1024,
    description: "10 MB",
  },
  audio: {
    maximumBytes: 25 * 1024 * 1024,
    description: "25 MB",
  },
  video: {
    maximumBytes: 100 * 1024 * 1024,
    description: "100 MB",
  },
  document: {
    maximumBytes: 20 * 1024 * 1024,
    description: "20 MB",
  },
};

/**
 * Default signed URL policy.
 *
 * Signed URLs should be short-lived.
 * Access authorization must happen before URL generation.
 */
export const DEFAULT_MEDIA_SIGNED_URL_POLICY:
  MediaSignedUrlPolicy = {
    minimumExpirySeconds: 60,
    maximumExpirySeconds: 3600,
    defaultExpirySeconds: 600,
  };

const MEDIA_CATEGORY_TO_TYPE: Record<
  MediaCategory,
  readonly MediaType[]
> = {
  gift_image: ["image"],
  gift_design: ["image"],
  gift_voice_message: ["audio"],
  gift_video_message: ["video"],
  gift_attachment: ["image", "audio", "video", "document"],
  surprise_card_artwork: ["image"],
  surprise_print_file: ["image", "document"],
  surprise_product_image: ["image"],
  profile_image: ["image"],
  corporate_branding: ["image"],
  support_attachment: ["image", "audio", "video", "document"],
  other: ["image", "audio", "video", "document"],
};

const SAFE_STORAGE_SEGMENT_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

const SHA256_PATTERN = /^[a-fA-F0-9]{64}$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeMimeType(value: string): string {
  return value.trim().toLowerCase().split(";")[0];
}

/**
 * Checks whether a media type is supported.
 */
export function isMediaType(value: unknown): value is MediaType {
  return typeof value === "string" &&
    (MEDIA_TYPES as readonly string[]).includes(value);
}

/**
 * Checks whether a media category is supported.
 */
export function isMediaCategory(
  value: unknown,
): value is MediaCategory {
  return typeof value === "string" &&
    (MEDIA_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Checks whether a media visibility value is supported.
 */
export function isMediaVisibility(
  value: unknown,
): value is MediaVisibility {
  const values: readonly string[] = [
    "private",
    "recipient_only",
    "owner_only",
    "authorized_admin",
    "public",
  ];

  return typeof value === "string" && values.includes(value);
}

/**
 * Checks whether a media status is supported.
 */
export function isMediaStatus(value: unknown): value is MediaStatus {
  const values: readonly string[] = [
    "pending_upload",
    "uploaded",
    "processing",
    "scanning",
    "approved",
    "rejected",
    "quarantined",
    "deleted",
    "expired",
  ];

  return typeof value === "string" && values.includes(value);
}

/**
 * Resolves the media type from an approved MIME type.
 */
export function getMediaTypeFromMimeType(
  mimeType: string,
): MediaType | null {
  const normalized = normalizeMimeType(mimeType);

  for (const [mediaType, mimeTypes] of Object.entries(
    SUPPORTED_MEDIA_MIME_TYPES,
  )) {
    if (mimeTypes.includes(normalized)) {
      return mediaType as MediaType;
    }
  }

  return null;
}

/**
 * Returns the approved extension for a MIME type.
 */
export function getMediaExtension(
  mimeType: string,
): string | null {
  return MEDIA_MIME_EXTENSIONS[normalizeMimeType(mimeType)] ?? null;
}

/**
 * Validates a media file before upload.
 */
export function validateMediaFile(
  input: MediaFileInput,
): MediaValidationResult {
  const errors: string[] = [];

  if (!isNonEmptyString(input.fileName)) {
    errors.push("A file name is required.");
  }

  if (!isNonEmptyString(input.mimeType)) {
    errors.push("A MIME type is required.");
  }

  if (!isMediaCategory(input.category)) {
    errors.push("Unsupported media category.");
  }

  if (
    !Number.isSafeInteger(input.sizeBytes) ||
    input.sizeBytes <= 0
  ) {
    errors.push("File size must be a positive safe integer.");
  }

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
    };
  }

  const mimeType = normalizeMimeType(input.mimeType);
  const mediaType = getMediaTypeFromMimeType(mimeType);
  const extension = getMediaExtension(mimeType);

  if (!mediaType || !extension) {
    errors.push("Unsupported file MIME type.");
  }

  if (
    mediaType &&
    isMediaCategory(input.category) &&
    !MEDIA_CATEGORY_TO_TYPE[input.category].includes(mediaType)
  ) {
    errors.push(
      "The file type is not permitted for this media category.",
    );
  }

  if (mediaType) {
    const limit = MEDIA_SIZE_LIMITS[mediaType];

    if (input.sizeBytes > limit.maximumBytes) {
      errors.push(
        `File exceeds the ${limit.description} ${mediaType} size limit.`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    mediaType: mediaType ?? undefined,
    extension: extension ?? undefined,
    errors,
  };
}

/**
 * Validates and throws when a media file is unacceptable.
 */
export function assertValidMediaFile(
  input: MediaFileInput,
): MediaValidationResult {
  const result = validateMediaFile(input);

  if (!result.valid) {
    throw new MediaError(
      "Media file validation failed.",
      "INVALID_MEDIA_FILE",
      400,
      { errors: result.errors },
    );
  }

  return result;
}

/**
 * Sanitizes a user-supplied filename.
 *
 * The returned filename is for display or metadata.
 * Storage paths should use generated identifiers.
 */
export function sanitizeMediaFileName(fileName: string): string {
  if (!isNonEmptyString(fileName)) {
    throw new MediaError(
      "A file name is required.",
      "INVALID_MEDIA_FILENAME",
    );
  }

  const normalized = fileName
    .normalize("NFKC")
    .replace(/\\/g, "/")
    .split("/")
    .pop() ?? "";

  const safe = normalized
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._-]+/, "")
    .slice(0, 120);

  if (!safe || safe === "." || safe === "..") {
    throw new MediaError(
      "The supplied file name is invalid.",
      "INVALID_MEDIA_FILENAME",
    );
  }

  return safe;
}

/**
 * Validates an identifier used as a storage-path segment.
 *
 * This prevents path traversal and arbitrary directory access.
 */
export function assertSafeStorageSegment(
  value: string,
  fieldName = "storage segment",
): string {
  if (
    !isNonEmptyString(value) ||
    !SAFE_STORAGE_SEGMENT_PATTERN.test(value)
  ) {
    throw new MediaError(
      `Invalid ${fieldName}.`,
      "INVALID_STORAGE_PATH",
    );
  }

  return value;
}

/**
 * Constructs a storage path using trusted identifiers.
 *
 * Example:
 * gifts/USER_ID/GIFT_ID/MEDIA_ID.mp3
 *
 * The identifiers must be generated or validated by the server.
 * Never use an arbitrary client-supplied storage path.
 */
export function buildMediaStoragePath(input: {
  area: string;
  ownerId: string;
  resourceId: string;
  mediaId: string;
  extension: string;
}): string {
  const area = assertSafeStorageSegment(input.area, "area");
  const ownerId = assertSafeStorageSegment(
    input.ownerId,
    "owner identifier",
  );
  const resourceId = assertSafeStorageSegment(
    input.resourceId,
    "resource identifier",
  );
  const mediaId = assertSafeStorageSegment(
    input.mediaId,
    "media identifier",
  );

  const extension = input.extension.toLowerCase();

  if (!/^[a-z0-9]{1,8}$/.test(extension)) {
    throw new MediaError(
      "Invalid media extension.",
      "INVALID_MEDIA_EXTENSION",
    );
  }

  return `${area}/${ownerId}/${resourceId}/${mediaId}.${extension}`;
}

/**
 * Validates a SHA-256 checksum.
 */
export function isValidSha256Checksum(
  checksum: string,
): boolean {
  return SHA256_PATTERN.test(checksum);
}

/**
 * Validates media processing metadata.
 */
export function validateMediaProcessingMetadata(
  metadata: MediaProcessingMetadata,
): void {
  const numericFields: Array<
    keyof Pick<
      MediaProcessingMetadata,
      "durationSeconds" | "width" | "height" | "frameRate" | "pageCount"
    >
  > = [
    "durationSeconds",
    "width",
    "height",
    "frameRate",
    "pageCount",
  ];

  for (const field of numericFields) {
    const value = metadata[field];

    if (value === undefined) continue;

    if (!Number.isFinite(value) || value <= 0) {
      throw new MediaError(
        `Invalid media processing value: ${field}.`,
        "INVALID_MEDIA_PROCESSING_METADATA",
      );
    }
  }

  if (
    metadata.thumbnailPath !== undefined &&
    !isNonEmptyString(metadata.thumbnailPath)
  ) {
    throw new MediaError(
      "Invalid thumbnail storage path.",
      "INVALID_MEDIA_PROCESSING_METADATA",
    );
  }
}

/**
 * Sanitizes metadata before it is stored or logged.
 *
 * Only explicitly approved fields are retained.
 */
export function sanitizeMediaMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!metadata) return {};

  const allowedKeys = new Set([
    "caption",
    "description",
    "locale",
    "durationSeconds",
    "width",
    "height",
    "frameRate",
    "pageCount",
    "altText",
  ]);

  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(metadata)) {
    if (!allowedKeys.has(key)) continue;

    if (
      typeof value === "string" &&
      value.length <= 2000
    ) {
      result[key] = value.trim();
      continue;
    }

    if (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value > 0
    ) {
      result[key] = value;
    }
  }

  return result;
}

/**
 * Validates a requested signed URL expiry.
 */
export function validateSignedUrlExpiry(
  expirySeconds: number,
  policy: MediaSignedUrlPolicy =
    DEFAULT_MEDIA_SIGNED_URL_POLICY,
): number {
  if (
    !Number.isInteger(expirySeconds) ||
    expirySeconds < policy.minimumExpirySeconds ||
    expirySeconds > policy.maximumExpirySeconds
  ) {
    throw new MediaError(
      "Requested signed URL expiry is outside the permitted range.",
      "INVALID_SIGNED_URL_EXPIRY",
    );
  }

  return expirySeconds;
}

/**
 * Determines whether a media record is eligible for access.
 *
 * This is only a status check. The calling service must
 * independently verify the user's ownership, gift access,
 * recipient identity, and permissions.
 */
export function isMediaAvailable(
  status: MediaStatus,
): boolean {
  return status === "approved";
}

/**
 * Determines whether media is eligible for processing.
 */
export function canProcessMedia(status: MediaStatus): boolean {
  return status === "uploaded" ||
    status === "processing" ||
    status === "scanning";
}

/**
 * Determines whether media can be permanently removed
 * from active application use.
 */
export function canDeleteMedia(status: MediaStatus): boolean {
  return status !== "deleted";
}

/**
 * Determines whether media has expired.
 */
export function isMediaExpired(
  expiresAt: string | undefined,
  now = new Date(),
): boolean {
  if (!expiresAt) return false;

  const expiry = Date.parse(expiresAt);

  if (!Number.isFinite(expiry)) {
    throw new MediaError(
      "Invalid media expiry date.",
      "INVALID_MEDIA_EXPIRY",
    );
  }

  return expiry <= now.getTime();
}

/**
 * Identifies media errors.
 */
export function isMediaError(
  error: unknown,
): error is MediaError {
  return error instanceof MediaError;
}
