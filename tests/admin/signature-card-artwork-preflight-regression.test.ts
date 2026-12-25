import { preflightSignatureCardArtwork } from "../../supabase/functions/_shared/signature-card-artwork-preflight.ts";
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string) => Deno.readTextFile(new URL(path, ROOT));

Deno.test("all three canonical Rewario card faces retain the exact 5:7 artboard", async () => {
  const paths = [
    "assets/images/cards/rewario-signature-card.svg",
    "assets/images/cards/rewario-signature-card-inside.svg",
    "assets/images/cards/rewario-signature-card-back.svg",
  ];
  for (const path of paths) {
    const source = await read(path);
    assertStringIncludes(source, 'viewBox="0 0 600 840"');
    assert(!/<script\b|<foreignObject\b|<!DOCTYPE|javascript:/i.test(source));
    const side = path.endsWith("-inside.svg") ? "inside" : path.endsWith("-back.svg") ? "back" : "front";
    const report = await preflightSignatureCardArtwork({ side, svg: source });
    assert(report.passed);
    assertEquals(report.productionReleaseEligible, false);
  }
});

Deno.test("the back-face linked logo is the sole documented artwork dependency", async () => {
  const back = await read("assets/images/cards/rewario-signature-card-back.svg");
  assertStringIncludes(back, 'href="/assets/images/brand/logo-light.svg"');
  const front = await read("assets/images/cards/rewario-signature-card.svg");
  const inside = await read("assets/images/cards/rewario-signature-card-inside.svg");
  assert(!/\bhref=/i.test(front));
  assert(!/\bhref=/i.test(inside));
});

Deno.test("artwork preflight is review-only and cannot authorise a print release", async () => {
  const source = await read("supabase/functions/_shared/signature-card-artwork-preflight.ts");
  assertStringIncludes(source, 'releaseState: "review_only"');
  assertStringIncludes(source, "productionReleaseEligible: false");
  assertStringIncludes(source, "EXPECTED_WIDTH = 600");
  assertStringIncludes(source, "EXPECTED_HEIGHT = 840");
});
