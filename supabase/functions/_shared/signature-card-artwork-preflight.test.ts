import { preflightSignatureCardArtwork } from "./signature-card-artwork-preflight.ts";

async function artwork(side: "front" | "inside" | "back"): Promise<string> {
  const path = side === "inside"
    ? "assets/images/cards/rewario-signature-card-inside.svg"
    : side === "front"
      ? "assets/images/cards/rewario-signature-card.svg"
      : "assets/images/cards/rewario-signature-card-back.svg";
  return await Deno.readTextFile(path);
}

Deno.test("signature artwork preflight accepts 600x840 exterior faces", async () => {
  for (const side of ["front", "back"] as const) {
    const report = await preflightSignatureCardArtwork({ side, svg: await artwork(side) });
    if (!report.passed || report.width !== 600 || report.height !== 840 ||
        report.productionReleaseEligible !== false || report.releaseState !== "review_only") {
      throw new Error(side + " artwork did not pass its portrait artboard contract.");
    }
  }
});

Deno.test("signature artwork preflight accepts a 1200x840 two-panel interior spread", async () => {
  const report = await preflightSignatureCardArtwork({ side: "inside", svg: await artwork("inside") });
  if (!report.passed || report.width !== 1200 || report.height !== 840 ||
      Math.abs(report.aspectRatio - 10 / 7) > 0.000001 ||
      report.productionReleaseEligible !== false) {
    throw new Error("The inside artwork did not pass its landscape spread contract.");
  }
});

Deno.test("signature artwork preflight rejects a portrait artboard used as an inside spread", async () => {
  const legacy = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 840"><rect width="600" height="840"/></svg>';
  let rejected = false;
  try { await preflightSignatureCardArtwork({ side: "inside", svg: legacy }); } catch { rejected = true; }
  if (!rejected) throw new Error("A single portrait panel was incorrectly accepted as the inside spread.");
});

Deno.test("signature artwork preflight rejects active SVG content", async () => {
  const unsafe = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 840"><script>alert(1)</script></svg>';
  let rejected = false;
  try { await preflightSignatureCardArtwork({ side: "inside", svg: unsafe }); } catch { rejected = true; }
  if (!rejected) throw new Error("Active SVG content was accepted.");
});
