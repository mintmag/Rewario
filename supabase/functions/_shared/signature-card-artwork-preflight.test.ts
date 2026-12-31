import { preflightSignatureCardArtwork } from "./signature-card-artwork-preflight.ts";

const svg = (body = "") => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 840">' + body + '</svg>';

Deno.test("preflight accepts canonical 600x840 artwork and returns a stable SHA-256", async () => {
  const source = svg('<rect width="600" height="840" fill="#fff"/>');
  const first = await preflightSignatureCardArtwork({ side: "front", svg: source });
  const second = await preflightSignatureCardArtwork({ side: "front", svg: source });
  if (!first.passed || first.width !== 600 || first.height !== 840 || first.aspectRatio !== 5 / 7) throw new Error("Canonical artboard did not pass.");
  if (first.sha256 !== second.sha256 || !/^[a-f0-9]{64}$/.test(first.sha256)) throw new Error("Artwork digest is not deterministic.");
  if (first.productionReleaseEligible !== false || first.releaseState !== "review_only") throw new Error("Preflight incorrectly authorised production.");
});

Deno.test("preflight rejects changed dimensions, active SVG and remote resources", async () => {
  const unsafe = [
    { side: "front" as const, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800"></svg>' },
    { side: "front" as const, svg: svg('<script>alert(1)</script>') },
    { side: "front" as const, svg: svg('<image href="https://example.com/image.png"/>') },
    { side: "front" as const, svg: svg('<rect onclick="alert(1)"/>') },
    { side: "inside" as const, svg: svg('<image href="/assets/images/brand/logo-light.svg"/>') },
  ];
  for (const item of unsafe) {
    let rejected = false;
    try { await preflightSignatureCardArtwork(item); } catch { rejected = true; }
    if (!rejected) throw new Error("Unsafe or mismatched artwork was accepted.");
  }
});

Deno.test("preflight permits only the known logo dependency on the back face", async () => {
  const report = await preflightSignatureCardArtwork({
    side: "back",
    svg: svg('<image href="/assets/images/brand/logo-light.svg" width="376" height="94"/>'),
  });
  if (report.dependencies.length !== 1 || !report.dependencies[0].includes("logo-light.svg")) throw new Error("Expected trusted logo dependency was not reported.");
  if (!report.warnings.some((warning) => warning.includes("embedded"))) throw new Error("Logo embedding warning is missing.");
});

Deno.test("preflight rejects oversized and malformed SVG input", async () => {
  for (const source of ["<svg></svg>", svg() + "x".repeat(512_001)]) {
    let rejected = false;
    try { await preflightSignatureCardArtwork({ side: "front", svg: source }); } catch { rejected = true; }
    if (!rejected) throw new Error("Malformed or oversized artwork was accepted.");
  }
});
