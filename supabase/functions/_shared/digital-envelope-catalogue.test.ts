import { resolveDigitalEnvelopeCatalogueSelection } from "./digital-envelope-catalogue.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function assertThrows(operation: () => unknown, message: string): void {
  let thrown = false;
  try { operation(); } catch { thrown = true; }
  assert(thrown, message);
}

const assetRows = [
  ["envelope_exterior", "exterior.webp"],
  ["envelope_flap", "flap.webp"],
  ["envelope_seal", "seal.webp"],
  ["envelope_preview", "preview.webp"],
].map(([asset_role, file]) => ({
  asset_role,
  storage_bucket: "rewario-designs",
  storage_path: `digital/envelopes/classic/${file}`,
  mime_type: "image/webp",
  is_active: true,
  is_required: true,
}));

const catalogueRow = {
  id: "a4b2b0f0-8c34-4d10-8f6b-123456789abc",
  design_code: "classic_gold",
  design_name: "Classic Gold",
  design_version: 3,
  publication_status: "published",
  is_active: true,
  supported_contexts: ["digital_gift"],
  available_from: null,
  available_until: null,
  renderer_config: {
    schemaVersion: 1,
    aspectRatio: "portrait",
    animation: { durationMs: 900, easing: "ease-in-out", enabled: true },
    reducedMotion: "direct-reveal",
  },
  assets: assetRows,
};

Deno.test("catalogue adapter resolves a published digital-only envelope into a frozen snapshot", () => {
  const selection = resolveDigitalEnvelopeCatalogueSelection(
    catalogueRow,
    { recipientName: "Ada" },
    Date.parse("2026-12-19T12:00:00.000Z"),
  );
  assert(selection.designId === catalogueRow.id, "Catalogue ID must be retained.");
  assert(selection.designVersion === 3, "Catalogue version must be retained.");
  assert(selection.snapshot.assets.length === 4, "All required envelope layers must be captured.");
  assert(selection.snapshot.personalisation.recipientName === "Ada", "Allowed personalisation must be captured.");
  assert(selection.snapshot.assets[0].storagePath === "digital/envelopes/classic/exterior.webp", "Storage identity must be snapshotted.");
});

Deno.test("catalogue adapter rejects draft, inactive and cross-service designs", () => {
  assertThrows(
    () => resolveDigitalEnvelopeCatalogueSelection({ ...catalogueRow, publication_status: "draft" }),
    "Draft designs must not be selectable.",
  );
  assertThrows(
    () => resolveDigitalEnvelopeCatalogueSelection({ ...catalogueRow, is_active: false }),
    "Inactive designs must not be selectable.",
  );
  assertThrows(
    () => resolveDigitalEnvelopeCatalogueSelection({
      ...catalogueRow,
      supported_contexts: ["digital_gift", "physical_surprise"],
    }),
    "Digital envelopes must not be reused as physical Surprises assets.",
  );
});

Deno.test("catalogue adapter rejects malformed nested assets and missing renderer configuration", () => {
  assertThrows(
    () => resolveDigitalEnvelopeCatalogueSelection({ ...catalogueRow, assets: "not-an-array" }),
    "Malformed assets must fail closed.",
  );
  assertThrows(
    () => resolveDigitalEnvelopeCatalogueSelection({
      ...catalogueRow,
      assets: assetRows.filter((asset) => asset.asset_role !== "envelope_flap"),
    }),
    "Missing required envelope layers must fail closed.",
  );
  assertThrows(
    () => resolveDigitalEnvelopeCatalogueSelection({ ...catalogueRow, renderer_config: null }),
    "Missing renderer config must fail closed.",
  );
});

Deno.test("catalogue adapter rejects invalid version and invalid availability timestamps", () => {
  assertThrows(
    () => resolveDigitalEnvelopeCatalogueSelection({ ...catalogueRow, design_version: 0 }),
    "Invalid design version must fail closed.",
  );
  assertThrows(
    () => resolveDigitalEnvelopeCatalogueSelection({ ...catalogueRow, available_from: "not-a-date" }),
    "Invalid availability timestamps must fail closed.",
  );
});
