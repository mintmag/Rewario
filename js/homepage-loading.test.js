function assertIncludes(source, value, label) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}
function assertExcludes(source, value, label) {
  if (source.includes(value)) throw new Error(label + ": must not include " + value);
}

Deno.test("homepage loads its independent stylesheets directly", async () => {
  const html = await Deno.readTextFile(new URL("../index.html", import.meta.url));
  for (const stylesheet of [
    "variables", "typography", "layout", "components",
    "forms", "cards", "responsive", "accessibility",
  ]) {
    assertIncludes(html, 'href="/css/' + stylesheet + '.css"', stylesheet + " stylesheet");
  }
  assertExcludes(html, 'href="/css/main.css"', "CSS import aggregator");
});

Deno.test("homepage keeps its critical path free of external scripts and app bundles", async () => {
  const html = await Deno.readTextFile(new URL("../index.html", import.meta.url));
  assertIncludes(html, 'type="module" src="/js/pwa.js"', "optional PWA enhancement");
  assertExcludes(html, "https://", "third-party URL in homepage markup");
  for (const bundle of [
    "/js/app.js", "/js/supabase.js", "/js/auth.js",
    "/js/admin-redemptions.js", "/js/gift-create.js", "/js/gift-reveal.js",
  ]) {
    assertExcludes(html, 'src="' + bundle + '"', bundle + " must stay route-local");
  }
});

Deno.test("homepage hero keeps the decorated signature envelope sealed with restrained gift motion", async () => {
  const html = await Deno.readTextFile(new URL("../index.html", import.meta.url));
  const css = await Deno.readTextFile(new URL("../css/premium-experience.css", import.meta.url));
  assertIncludes(html, 'src="/assets/images/brand/landing-envelope-art.svg"', "approved decorated envelope artwork");
  assertIncludes(html, 'class="landing-envelope-art"', "closed envelope hero artwork");
  assertIncludes(html, 'class="landing-envelope-seal"', "integrated Rewario ribbon-R wax seal");
  assertIncludes(html, 'class="gift-spark gift-spark--one"', "gift sparkle detail");
  assertIncludes(css, "@keyframes landing-gift-bounce", "restrained closed-envelope motion");
  assertIncludes(css, "prefers-reduced-motion:reduce", "reduced-motion accessibility");
  assertExcludes(html, "landing-envelope__card", "the homepage must not reveal a card");
  assertExcludes(html, "landing-card-cover", "the homepage must not open the envelope");
  assertExcludes(html, "landing-card-inside", "the homepage must not show the recipient card");
});
