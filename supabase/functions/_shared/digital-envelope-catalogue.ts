/**
 * Rewario — Digital envelope catalogue row adapter.
 *
 * Converts trusted Supabase rows into the renderer contract. This is a
 * server-side adapter: do not pass untrusted browser objects as catalogue
 * records, and never return storage object paths as public asset URLs.
 */

import {
  createDigitalEnvelopeSnapshot,
  type DigitalEnvelopeSnapshot,
  type DigitalEnvelopeDesignRecord,
} from "./gift-envelope.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") throw new Error(`Digital envelope ${field} is invalid.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) {
    throw new Error(`Digital envelope ${field} is invalid.`);
  }
  return normalized;
}

function nullableTimestamp(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Digital envelope ${field} is invalid.`);
  }
  return new Date(value).toISOString();
}

export interface DigitalEnvelopeCatalogueSelection {
  designId: string;
  designCode: string;
  designName: string;
  designVersion: number;
  snapshot: DigitalEnvelopeSnapshot;
}

/**
 * Expected query shape from digital_envelope_designs with nested
 * digital_envelope_design_assets. Keep the SQL column names explicit here so
 * schema changes fail closed rather than silently rendering partial designs.
 */
export function resolveDigitalEnvelopeCatalogueSelection(
  row: unknown,
  personalisation?: unknown,
  nowMs = Date.now(),
): DigitalEnvelopeCatalogueSelection {
  if (!isRecord(row)) throw new Error("Digital envelope catalogue row must be an object.");

  const design: DigitalEnvelopeDesignRecord = {
    id: requiredText(row.id, "ID", 36),
    designCode: requiredText(row.design_code, "code", 64),
    designName: requiredText(row.design_name, "name", 120),
    designVersion: row.design_version as number,
    publicationStatus: requiredText(row.publication_status, "publication status", 16),
    active: row.is_active as boolean,
    supportedContexts: Array.isArray(row.supported_contexts)
      ? row.supported_contexts as string[]
      : [],
    availableFrom: nullableTimestamp(row.available_from, "availability start"),
    availableUntil: nullableTimestamp(row.available_until, "availability end"),
    rendererConfig: row.renderer_config,
  };

  if (!Array.isArray(row.assets)) {
    throw new Error("Digital envelope catalogue assets are missing.");
  }

  const assets = row.assets.map((asset) => {
    if (!isRecord(asset)) throw new Error("Digital envelope asset row is invalid.");
    return {
      role: asset.asset_role,
      storageBucket: asset.storage_bucket,
      storagePath: asset.storage_path,
      mimeType: asset.mime_type,
      active: asset.is_active,
      required: asset.is_required,
    };
  });

  const snapshot = createDigitalEnvelopeSnapshot({
    design,
    assets,
    personalisation,
  }, nowMs);

  return {
    designId: design.id,
    designCode: design.designCode,
    designName: design.designName,
    designVersion: design.designVersion,
    snapshot,
  };
}
