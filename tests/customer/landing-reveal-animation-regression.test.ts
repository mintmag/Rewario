import { assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("landing reveal lifts the card clear of the envelope before opening it", async () => {
  const css = await Deno.readTextFile(new URL("../../css/premium-experience.css", import.meta.url));
  const rise = css.match(/@keyframes landing-card-rise\{([^}]+(?:\}[^}]*)?)\}/)?.[1] ?? "";
  assertStringIncludes(css, "z-index:7");
  assertStringIncludes(css, "translate3d(0,-112%,48px)");
  assertStringIncludes(css, "@keyframes landing-flap-open");
  assertStringIncludes(css, "@keyframes landing-cover-open");
  assertStringIncludes(css, "@keyframes landing-card-rise");\n  assertStringIncludes(css, "32%,84%{z-index:7;transform:translate3d(0,-112%,48px)}");
  if (!css.includes("prefers-reduced-motion:reduce")) throw new Error("Reduced-motion fallback is required.");
});
