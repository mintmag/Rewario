import {
  assertPublishedDigitalEnvelopeDesign,
  createDigitalEnvelopeSnapshot,
  parseDigitalEnvelopeRendererConfig,
  validateDigitalEnvelopeAssets,
} from "./gift-envelope.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function assertThrows(operation: () => unknown, message: string): void {
  let thrown = false;
  try { operation(); } catch { thrown = true; }
  assert(thrown, message);
}

const config = {
  schemaVersion: 1,
  aspectRatio: "portrait",
  animation: { durationMs: 900, easing: "ease-in-out", enabled: true },
  reducedMotion: "direct-reveal",
};

const assets = [
  "envelope_exterior",
  "envelope_flap",
  "envelope_seal",
  "envelope_preview",
].map((role) => ({
  role,
  storageBucket: "rewario-designs",
  storagePath: `digital/envelopes/classic/${role}.webp`,
  mimeType: "image/webp",
  active: true,
  required: true,
}));

Deno.test("digital envelope renderer accepts bounded structured configuration", () => {
  const parsed = parseDigitalEnvelopeRendererConfig(config);
  assert(parsed.animation.durationMs === 900, "Animation duration should be retained.");
  assert(parsed.reducedMotion === "direct-reveal", "Reduced-motion fallback must be retained.");
});

Deno.test("digital envelope renderer rejects executable and unknown configuration keys", () => {
  assertThrows(
    () => parseDigitalEnvelopeRendererConfig({ ...config, script: "alert(1)" }),
    "Unknown executable configuration must be rejected.",
  );
  assertThrows(
    () => parseDigitalEnvelopeRendererConfig({
      ...config,
      animation: { ...config.animation, css: "transform: rotate(90deg)" },
    }),
    "Arbitrary CSS must be rejected.",
  );
});

Deno.test("digital envelope renderer bounds animation and requires reduced-motion fallback", () => {
  assertThrows(
    () => parseDigitalEnvelopeRendererConfig({
      ...config,
      animation: { ...config.animation, durationMs: 9000 },
    }),
    "Excessive animation duration must be rejected.",
  );
  assertThrows(
    () => parseDigitalEnvelopeRendererConfig({ ...config, reducedMotion: "none" }),
    "Missing reduced-motion behavior must be rejected.",
  );
});

Deno.test("digital envelope assets require exterior, flap, seal and preview roles", () => {
  const parsed = validateDigitalEnvelopeAssets(assets);
  assert(parsed.length === 4, "Expected four required envelope layers.");
  assertThrows(
    () => validateDigitalEnvelopeAssets(assets.filter((asset) => asset.role !== "envelope_flap")),
    "Missing flap asset must be rejected.",
  );
});

Deno.test("digital envelope assets reject traversal, remote URLs and executable MIME types", () => {
  assertThrows(
    () => validateDigitalEnvelopeAssets(assets.map((asset, index) =>
      index === 0 ? { ...asset, storagePath: "../private/secret.webp" } : asset
    )),
    "Path traversal must be rejected.",
  );
  assertThrows(
    () => validateDigitalEnvelopeAssets(assets.map((asset, index) =>
      index === 0 ? { ...asset, storagePath: "https://evil.example/image.webp" } : asset
    )),
    "Remote URLs must be rejected as storage identity.",
  );
  assertThrows(
    () => validateDigitalEnvelopeAssets(assets.map((asset, index) =>
      index === 0 ? { ...asset, mimeType: "text/html" } : asset
    )),
    "Executable or unsupported MIME types must be rejected.",
  );
});

Deno.test("digital envelope design must be published, active, versioned and Gifts-only", () => {
  const design = {
    id: "a4b2b0f0-8c34-4d10-8f6b-123456789abc",
    publicationStatus: "published",
    active: true,
    supportedContexts: ["digital_gift"],
    designVersion: 2,
    availableFrom: null,
    availableUntil: null,
  };
  assertPublishedDigitalEnvelopeDesign(design, Date.parse("2026-12-19T00:00:00Z"));
  assertThrows(
    () => assertPublishedDigitalEnvelopeDesign({ ...design, supportedContexts: ["digital_gift", "physical_surprise"] }),
    "Physical Surprises must not inherit the digital envelope catalogue.",
  );
  assertThrows(
    () => assertPublishedDigitalEnvelopeDesign({ ...design, publicationStatus: "draft" }),
    "Draft designs must not be selectable.",
  );
});


Deno.test("digital envelope snapshot freezes selected design version, assets and personalisation", () => {
  const design = {
    id: "a4b2b0f0-8c34-4d10-8f6b-123456789abc",
    designCode: "classic_gold",
    designName: "Classic Gold",
    designVersion: 3,
    publicationStatus: "published",
    active: true,
    supportedContexts: ["digital_gift"],
    availableFrom: null,
    availableUntil: null,
    rendererConfig: config,
  };
  const snapshot = createDigitalEnvelopeSnapshot({
    design,
    assets,
    personalisation: {
      recipientName: "Ada",
      senderDisplayName: "Tomi",
    },
    capturedAt: "2026-12-19T12:00:00.000Z",
  }, Date.parse("2026-12-19T12:00:00.000Z"));

  assert(snapshot.designVersion === 3, "Selected design version must be snapshotted.");
  assert(snapshot.assets.length === 4, "Active envelope asset references must be snapshotted.");
  assert(snapshot.personalisation.recipientName === "Ada", "Recipient personalisation must be retained.");
  assert(snapshot.capturedAt === "2026-12-19T12:00:00.000Z", "Snapshot time must be normalised.");
});

Deno.test("digital envelope snapshot rejects unapproved personalisation and invalid design state", () => {
  const design = {
    id: "a4b2b0f0-8c34-4d10-8f6b-123456789abc",
    designCode: "classic_gold",
    designName: "Classic Gold",
    designVersion: 1,
    publicationStatus: "published",
    active: true,
    supportedContexts: ["digital_gift"],
    availableFrom: null,
    availableUntil: null,
    rendererConfig: config,
  };
  assertThrows(
    () => createDigitalEnvelopeSnapshot({
      design,
      assets,
      personalisation: { recipientName: "Ada", rawHtml: "<script>" },
    }),
    "Unapproved personalisation fields must be rejected.",
  );
  assertThrows(
    () => createDigitalEnvelopeSnapshot({
      design: { ...design, publicationStatus: "archived" },
      assets,
    }),
    "Archived designs must not be snapshotted for new gifts.",
  );
});


Deno.test("digital envelope snapshot is detached from later catalogue mutations", () => {
  const mutableDesign = {
    id: "a4b2b0f0-8c34-4d10-8f6b-123456789abc",
    designCode: "classic_gold",
    designName: "Classic Gold",
    designVersion: 4,
    publicationStatus: "published",
    active: true,
    supportedContexts: ["digital_gift"],
    availableFrom: null,
    availableUntil: null,
    rendererConfig: {
      schemaVersion: 1,
      aspectRatio: "portrait",
      animation: { durationMs: 900, easing: "ease-in-out", enabled: true },
      reducedMotion: "direct-reveal",
    },
  };
  const mutableAssets = assets.map((asset) => ({ ...asset }));
  const snapshot = createDigitalEnvelopeSnapshot({
    design: mutableDesign,
    assets: mutableAssets,
    personalisation: { recipientName: "Ada" },
  }, Date.parse("2026-12-19T12:00:00.000Z"));

  mutableDesign.designName = "Renamed after purchase";
  mutableDesign.designVersion = 5;
  mutableDesign.rendererConfig.animation.durationMs = 10;
  mutableAssets[0].storagePath = "replaced/after-purchase.webp";

  assert(snapshot.designName === "Classic Gold", "Snapshot name must not follow catalogue edits.");
  assert(snapshot.designVersion === 4, "Snapshot version must not follow catalogue edits.");
  assert(snapshot.rendererConfig.animation.durationMs === 900, "Snapshot renderer config must be detached.");
  assert(
    snapshot.assets[0].storagePath !== "replaced/after-purchase.webp",
    "Snapshot asset references must not follow catalogue edits.",
  );
});
