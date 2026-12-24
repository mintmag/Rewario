import { assertStringIncludes, assertStringExcludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("landing hero displays the closed decorated Rewario envelope with gift-like motion", async () => {
  const html = await Deno.readTextFile(new URL("../../index.html", import.meta.url));
  const css = await Deno.readTextFile(new URL("../../css/premium-experience.css", import.meta.url));
  assertStringIncludes(html, 'src="/assets/images/brand/landing-envelope-art.svg"');
  assertStringIncludes(html, 'class="landing-envelope-art"');
  assertStringIncludes(html, 'class="gift-spark gift-spark--one"');
  assertStringIncludes(html, 'class="gift-spark gift-spark--six"');
  assertStringIncludes(css, "@keyframes landing-gift-bounce");
  assertStringIncludes(css, "@keyframes gift-spark-float");
  assertStringIncludes(css, "@keyframes gift-splash-ring");
  assertStringIncludes(css, "width:min(100%,390px)");
  assertStringIncludes(css, "width:min(82vw,280px)");
  assertStringIncludes(css, "prefers-reduced-motion:reduce");
  assertStringExcludes(html, 'class="landing-envelope__card"');
  assertStringExcludes(html, 'class="landing-envelope__flap"');
  assertStringExcludes(html, 'class="landing-card-inside"');
});
