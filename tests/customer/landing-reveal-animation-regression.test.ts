import { assert, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("landing hero displays the closed decorated Rewario envelope with gift-like motion", async () => {
  const html = await Deno.readTextFile(new URL("../../index.html", import.meta.url));
  const css = await Deno.readTextFile(new URL("../../css/premium-experience.css", import.meta.url));
  assertStringIncludes(html, 'src="/assets/images/brand/landing-envelope-art.svg"');
  assertStringIncludes(html, 'class="landing-envelope-art"');
  assertStringIncludes(html, 'class="landing-envelope-motion"');
  assertStringIncludes(html, 'class="landing-envelope-seal"');
  assertStringIncludes(html, 'src="/assets/images/brand/envelope-seal.svg"');
  assertStringIncludes(html, 'class="gift-spark gift-spark--one"');
  assertStringIncludes(html, 'class="gift-spark gift-spark--six"');
  assertStringIncludes(css, "@keyframes landing-gift-bounce");
  assertStringIncludes(css, "@keyframes gift-spark-float");
  assertStringIncludes(css, "@keyframes gift-splash-ring");
  assertStringIncludes(css, ".landing-envelope-motion");
  assertStringIncludes(css, ".landing-envelope-motion .landing-envelope-seal");
  assertStringIncludes(css, "top:70.5%");
  assertStringIncludes(css, "animation:landing-gift-bounce 2.8s");
  assertStringIncludes(css, "width:min(100%,390px)");
  assertStringIncludes(css, "width:min(82vw,280px)");
  assertStringIncludes(css, "prefers-reduced-motion:reduce");
  assert(!html.includes('class="landing-envelope__card"'));
  assert(!html.includes('class="landing-envelope__flap"'));
  assert(!html.includes('class="landing-card-inside"'));
});

Deno.test("landing and recipient envelope signatures use the approved integrated Rewario ribbon-R artwork", async () => {
  const landing = await Deno.readTextFile(new URL("../../assets/images/brand/landing-envelope-art.svg", import.meta.url));
  const recipient = await Deno.readTextFile(new URL("../../assets/images/brand/signature-envelope-closed.svg", import.meta.url));
  const seal = await Deno.readTextFile(new URL("../../assets/images/brand/envelope-seal.svg", import.meta.url));
  const reveal = await Deno.readTextFile(new URL("../../recipient/reveal.html", import.meta.url));
  assertStringIncludes(landing, 'viewBox="0 0 1152 864"');
  assertStringIncludes(landing, 'Thoughtfully given. Freely chosen.');
  assertStringIncludes(landing, "canonical envelope-seal.svg is overlaid");
  assertStringIncludes(seal, "integrated Rewario ribbon-R symbol");
  assertStringIncludes(recipient, "Exact ribbon-R path geometry");
  assertStringIncludes(recipient, "translate(434.5 482.8) scale(.62)");
  assertStringIncludes(seal, "Rewario signature wax seal");
  assertStringIncludes(reveal, "signature-envelope-closed.svg");
  assertStringIncludes(reveal, 'src="/assets/images/brand/envelope-seal.svg"');
});
