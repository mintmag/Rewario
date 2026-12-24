import { buildPhysicalCardProofGeometry, validatePhysicalCardProofContent } from "./physical-card-proof.ts";
Deno.test("print proof geometry includes 3 mm bleed and 300 DPI trim/safe boxes", () => {
  const result = buildPhysicalCardProofGeometry({ widthMm: 148, heightMm: 210, bleedRequired: true, safeMarginMm: 5 });
  if (result.bleedMm !== 3 || result.dpi !== 300) throw new Error("Unexpected bleed or DPI.");
  if (result.canvasWidthMm !== 154 || result.canvasHeightMm !== 216) throw new Error("Bleed was not included.");
  if (result.trimBoxPx.x <= 0 || result.safeBoxPx.x <= result.trimBoxPx.x) throw new Error("Trim and safe boxes are not correctly nested.");
});
Deno.test("print proof geometry rejects unsafe dimensions, margins and resolution", () => {
  const specs = [
    { widthMm: 10, heightMm: 210, bleedRequired: true, safeMarginMm: 3 },
    { widthMm: 148, heightMm: 210, bleedRequired: true, safeMarginMm: 80 },
    { widthMm: 148, heightMm: 210, bleedRequired: true, safeMarginMm: 3, dpi: 72 },
    { widthMm: 148, heightMm: 210, bleedRequired: true, safeMarginMm: 3, dpi: 601 },
  ];
  for (const spec of specs) {
    let rejected = false; try { buildPhysicalCardProofGeometry(spec); } catch { rejected = true; }
    if (!rejected) throw new Error("Unsafe print specification was accepted.");
  }
});
Deno.test("proof content normalises text and rejects control characters", () => {
  const proof = validatePhysicalCardProofContent({ side: "inside", message: "  Hello\r\nthere  ", senderDisplayName: "Rewario" });
  if (proof.message !== "Hello\nthere") throw new Error("Proof message was not normalised.");
  let rejected = false; try { validatePhysicalCardProofContent({ side: "inside", message: "unsafe\u0000text" }); } catch { rejected = true; }
  if (!rejected) throw new Error("Control characters were accepted.");
});
Deno.test("recipient portrait cannot enter a print proof before approval and sanitisation", () => {
  let rejected = false;
  try { validatePhysicalCardProofContent({ side: "inside", portraitRequired: true, portraitApproved: true, portraitSanitised: false }); } catch { rejected = true; }
  if (!rejected) throw new Error("Unprocessed portrait was accepted.");
  validatePhysicalCardProofContent({ side: "inside", portraitRequired: true, portraitApproved: true, portraitSanitised: true });
});
