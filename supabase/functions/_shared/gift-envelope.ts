/**
 * Rewario — Digital envelope renderer contract.
 *
 * Pure validation only. Catalogue rows and asset metadata must be loaded
 * from trusted server-side sources before calling these functions.
 * This module never resolves URLs, fetches assets, or authorises a reveal.
 */

export const DIGITAL_ENVELOPE_ASSET_ROLES = [
  "envelope_exterior",
  "envelope_flap",
  "envelope_seal",
  "envelope_interior",
  "envelope_preview",
  "envelope_texture",
  "envelope_decoration",
] as const;

export type DigitalEnvelopeAssetRole =
  typeof DIGITAL_ENVELOPE_ASSET_ROLES[number];

export interface DigitalEnvelopeAsset {
  role: DigitalEnvelopeAssetRole;
  storageBucket: string;
  storagePath: string;
  mimeType: string;
  active: boolean;
  required: boolean;
}

export interface DigitalEnvelopeRendererConfig {
  schemaVersion: 1;
  aspectRatio: "portrait" | "landscape" | "square";
  animation: {
    durationMs: number;
    easing: "ease" | "ease-in-out" | "linear";
    enabled: boolean;
  };
  reducedMotion: "direct-reveal";
}

const CONFIG_KEYS = ["schemaVersion", "aspectRatio", "animation", "reducedMotion"];
const ANIMATION_KEYS = ["durationMs", "easing", "enabled"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_BUCKET = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const SAFE_PATH = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,511}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertExactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new Error(`${label} contains unsupported fields.`);
}

export function parseDigitalEnvelopeRendererConfig(
  value: unknown,
): DigitalEnvelopeRendererConfig {
  if (!isRecord(value)) throw new Error("Envelope renderer configuration must be an object.");
  assertExactKeys(value, CONFIG_KEYS, "Envelope renderer configuration");

  if (value.schemaVersion !== 1) throw new Error("Unsupported envelope renderer schema version.");
  if (!["portrait", "landscape", "square"].includes(String(value.aspectRatio))) {
    throw new Error("Unsupported envelope aspect ratio.");
  }
  if (value.reducedMotion !== "direct-reveal") {
    throw new Error("A direct-reveal reduced-motion fallback is required.");
  }
  if (!isRecord(value.animation)) throw new Error("Envelope animation configuration must be an object.");
  assertExactKeys(value.animation, ANIMATION_KEYS, "Envelope animation configuration");

  const { durationMs, easing, enabled } = value.animation;
  if (!Number.isInteger(durationMs) || Number(durationMs) < 0 || Number(durationMs) > 2500) {
    throw new Error("Envelope animation duration is outside the permitted range.");
  }
  if (!["ease", "ease-in-out", "linear"].includes(String(easing))) {
    throw new Error("Unsupported envelope animation easing.");
  }
  if (typeof enabled !== "boolean") throw new Error("Envelope animation enabled must be boolean.");

  return {
    schemaVersion: 1,
    aspectRatio: value.aspectRatio as DigitalEnvelopeRendererConfig["aspectRatio"],
    animation: {
      durationMs: Number(durationMs),
      easing: easing as DigitalEnvelopeRendererConfig["animation"]["easing"],
      enabled,
    },
    reducedMotion: "direct-reveal",
  };
}

export function validateDigitalEnvelopeAssets(
  value: unknown,
): DigitalEnvelopeAsset[] {
  if (!Array.isArray(value)) throw new Error("Envelope assets must be an array.");
  const assets: DigitalEnvelopeAsset[] = [];
  const seen = new Set<string>();

  for (const item of value) {
    if (!isRecord(item)) throw new Error("Envelope asset must be an object.");
    assertExactKeys(
      item,
      ["role", "storageBucket", "storagePath", "mimeType", "active", "required"],
      "Envelope asset",
    );

    const role = item.role;
    const bucket = item.storageBucket;
    const path = item.storagePath;
    const mime = item.mimeType;

    if (!DIGITAL_ENVELOPE_ASSET_ROLES.includes(role as DigitalEnvelopeAssetRole)) {
      throw new Error("Unsupported digital-envelope asset role.");
    }
    if (typeof bucket !== "string" || !SAFE_BUCKET.test(bucket)) {
      throw new Error("Unsafe envelope asset bucket.");
    }
    if (
      typeof path !== "string" ||
      !SAFE_PATH.test(path) ||
      path.includes("..") ||
      path.startsWith("/")
    ) {
      throw new Error("Unsafe envelope asset storage path.");
    }
    if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp") {
      throw new Error("Unsupported envelope asset MIME type.");
    }
    if (typeof item.active !== "boolean" || typeof item.required !== "boolean") {
      throw new Error("Envelope asset flags must be boolean.");
    }

    const identity = `${role}:${bucket}:${path}`;
    if (seen.has(identity)) throw new Error("Duplicate envelope asset.");
    seen.add(identity);

    assets.push({
      role: role as DigitalEnvelopeAssetRole,
      storageBucket: bucket,
      storagePath: path,
      mimeType: mime,
      active: item.active,
      required: item.required,
    });
  }

  const activeRoles = new Set(assets.filter((asset) => asset.active).map((asset) => asset.role));
  for (const requiredRole of ["envelope_exterior", "envelope_flap", "envelope_seal", "envelope_preview"] as const) {
    if (!activeRoles.has(requiredRole)) {
      throw new Error(`Required envelope asset role is missing: ${requiredRole}.`);
    }
  }

  return assets;
}

export function assertPublishedDigitalEnvelopeDesign(value: unknown, nowMs = Date.now()): void {
  if (!isRecord(value)) throw new Error("Envelope design record must be an object.");
  const id = value.id;
  if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new Error("Invalid envelope design ID.");
  if (value.publicationStatus !== "published" || value.active !== true) {
    throw new Error("Envelope design is not published and active.");
  }
  if (
    !Array.isArray(value.supportedContexts) ||
    !value.supportedContexts.includes("digital_gift") ||
    value.supportedContexts.some((context) => context !== "digital_gift")
  ) {
    throw new Error("Envelope design is not exclusively available to digital Gifts.");
  }
  if (!Number.isInteger(value.designVersion) || Number(value.designVersion) < 1) {
    throw new Error("Invalid envelope design version.");
  }
  const from = value.availableFrom === null ? null : Date.parse(String(value.availableFrom));
  const until = value.availableUntil === null ? null : Date.parse(String(value.availableUntil));
  if (value.availableFrom !== null && (!Number.isFinite(from) || Number(from) > nowMs)) {
    throw new Error("Envelope design is not yet available.");
  }
  if (value.availableUntil !== null && (!Number.isFinite(until) || Number(until) <= nowMs)) {
    throw new Error("Envelope design is no longer available.");
  }
}


export interface DigitalEnvelopeDesignRecord {
  id: string;
  designCode: string;
  designName: string;
  designVersion: number;
  publicationStatus: string;
  active: boolean;
  supportedContexts: string[];
  availableFrom: string | null;
  availableUntil: string | null;
  rendererConfig: unknown;
}

export interface DigitalEnvelopeSnapshot {
  snapshotSchemaVersion: 1;
  designId: string;
  designCode: string;
  designName: string;
  designVersion: number;
  capturedAt: string;
  rendererConfig: DigitalEnvelopeRendererConfig;
  assets: Array<{
    role: DigitalEnvelopeAssetRole;
    storageBucket: string;
    storagePath: string;
    mimeType: string;
  }>;
  personalisation: {
    recipientName?: string;
    senderDisplayName?: string;
    companyName?: string;
  };
}

function snapshotText(value: unknown, field: string, maxLength: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`Envelope ${field} must be text.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength || /[<>]/.test(normalized)) {
    throw new Error(`Envelope ${field} is invalid.`);
  }
  return normalized;
}

/**
 * Build the immutable-at-capture snapshot from trusted catalogue rows.
 * Persist the returned value with the gift draft; do not reconstruct it from
 * mutable catalogue data when an existing gift is later revealed.
 */
export function createDigitalEnvelopeSnapshot(input: {
  design: DigitalEnvelopeDesignRecord;
  assets: unknown;
  personalisation?: unknown;
  capturedAt?: string;
}, nowMs = Date.now()): DigitalEnvelopeSnapshot {
  const { design } = input;
  assertPublishedDigitalEnvelopeDesign({
    id: design.id,
    publicationStatus: design.publicationStatus,
    active: design.active,
    supportedContexts: design.supportedContexts,
    designVersion: design.designVersion,
    availableFrom: design.availableFrom,
    availableUntil: design.availableUntil,
  }, nowMs);

  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(design.designCode)) {
    throw new Error("Invalid digital envelope design code.");
  }
  const designName = snapshotText(design.designName, "design name", 120);
  if (!designName) throw new Error("Digital envelope design name is required.");

  const rendererConfig = parseDigitalEnvelopeRendererConfig(design.rendererConfig);
  const assets = validateDigitalEnvelopeAssets(input.assets)
    .filter((asset) => asset.active)
    .map(({ role, storageBucket, storagePath, mimeType }) => ({
      role,
      storageBucket,
      storagePath,
      mimeType,
    }));

  const personalisation = isRecord(input.personalisation) ? input.personalisation : {};
  assertExactKeys(
    personalisation,
    ["recipientName", "senderDisplayName", "companyName"],
    "Envelope personalisation",
  );

  const capturedAt = input.capturedAt ?? new Date(nowMs).toISOString();
  if (!Number.isFinite(Date.parse(capturedAt))) {
    throw new Error("Envelope snapshot capture time is invalid.");
  }

  return {
    snapshotSchemaVersion: 1,
    designId: design.id,
    designCode: design.designCode,
    designName,
    designVersion: design.designVersion,
    capturedAt: new Date(capturedAt).toISOString(),
    rendererConfig,
    assets,
    personalisation: {
      ...(snapshotText(personalisation.recipientName, "recipient name", 120)
        ? { recipientName: snapshotText(personalisation.recipientName, "recipient name", 120) }
        : {}),
      ...(snapshotText(personalisation.senderDisplayName, "sender display name", 120)
        ? { senderDisplayName: snapshotText(personalisation.senderDisplayName, "sender display name", 120) }
        : {}),
      ...(snapshotText(personalisation.companyName, "company name", 160)
        ? { companyName: snapshotText(personalisation.companyName, "company name", 160) }
        : {}),
    },
  };
}
