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

Deno.test("homepage hero demonstrates the envelope-to-card reveal", async () => {
  const html = await Deno.readTextFile(new URL("../index.html", import.meta.url));
  const css = await Deno.readTextFile(new URL("../css/premium-experience.css", import.meta.url));
  for (const value of ["landing-envelope__flap", "landing-envelope__seal", "landing-card-cover", "landing-card-inside"]) {
    assertIncludes(html, value, "landing reveal markup");
  }
  for (const value of ["landing-flap-open", "landing-card-rise", "landing-cover-open", "prefers-reduced-motion:reduce"]) {
    assertIncludes(css, value, "landing reveal animation");
  }
});
