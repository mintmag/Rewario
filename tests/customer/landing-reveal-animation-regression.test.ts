import { assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("landing reveal lifts the card clearly above the envelope before opening it", async () => {
  const css = await Deno.readTextFile(new URL("../../css/premium-experience.css", import.meta.url));
  assertStringIncludes(css, "z-index:7");
  assertStringIncludes(css, "translate3d(0,-130%,48px)");
  assertStringIncludes(css, "@keyframes landing-card-rise");
  assertStringIncludes(css, "@keyframes landing-flap-open");
  assertStringIncludes(css, "@keyframes landing-cover-open");
  assertStringIncludes(css, ".landing-envelope__card{position:absolute;z-index:0;");
  assertStringIncludes(css, "0%,12%{z-index:0;transform:translate3d(0,0,0)}");
  assertStringIncludes(css, "18%,22%{z-index:6;transform:rotateX(178deg)}");
  assertStringIncludes(css, "0%,24%{z-index:0;transform:translate3d(0,0,0)}");
  assertStringIncludes(css, "26%{z-index:7;transform:translate3d(0,-5%,12px)}");
  assertStringIncludes(css, "42%,84%{z-index:7;transform:translate3d(0,-130%,48px)}");
  assertStringIncludes(css, "@media(prefers-reduced-motion:reduce)");
  assertStringIncludes(css, ".landing-card-cover{transform:none}");
  assertStringIncludes(css, ".landing-envelope__card{z-index:0;transform:translate3d(0,0,0)}");
});

Deno.test("landing page keeps the animated envelope, card cover and inner message as separate layers", async () => {
  const html = await Deno.readTextFile(new URL("../../index.html", import.meta.url));
  assertStringIncludes(html, 'class="landing-envelope__back"');
  assertStringIncludes(html, 'class="landing-envelope__card"');
  assertStringIncludes(html, 'class="landing-card-cover"');
  assertStringIncludes(html, 'class="landing-card-inside"');
  assertStringIncludes(html, 'class="landing-envelope__pocket"');
  assertStringIncludes(html, 'class="landing-envelope__flap"');
  assertStringIncludes(html, 'class="landing-envelope__seal"');
});
