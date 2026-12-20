const read = (path: string) => Deno.readTextFile(new URL(path, import.meta.url));

Deno.test("public homepage is indexable and has meaningful primary metadata", async () => {
  const html = await read("../../index.html");
  if (!/<title>[^<]{5,80}<\/title>/i.test(html)) throw new Error("Homepage needs a useful title.");
  if (!/<meta name="description" content="[^"]{50,200}">/i.test(html)) {
    throw new Error("Homepage needs a useful, bounded meta description.");
  }
  if (!/<h1\b[^>]*>[^<]+<\/h1>/i.test(html)) throw new Error("Homepage needs a primary H1.");
  if (/<meta name="robots" content="noindex/i.test(html)) {
    throw new Error("The public homepage must not be marked noindex.");
  }
});

Deno.test("guest gift reveal page is explicitly excluded from search indexing", async () => {
  const html = await read("../../recipient/reveal.html");
  if (!/<meta name="robots" content="noindex, nofollow">/i.test(html)) {
    throw new Error("Guest reveal page must carry noindex/nofollow.");
  }
});

Deno.test("all current authentication pages explicitly opt out of search indexing", async () => {
  const pages = [
    "../../auth/callback.html",
    "../../auth/forgot-password.html",
    "../../auth/login.html",
    "../../auth/reset-password.html",
    "../../auth/signup.html",
  ];
  for (const path of pages) {
    const html = await read(path);
    if (!/<meta name="robots" content="noindex, nofollow">/i.test(html)) {
      throw new Error(`Authentication page is missing noindex: ${path}`);
    }
  }
});

Deno.test("robots policy permits crawlers to observe auth and reveal noindex directives", async () => {
  const robots = await read("../../robots.txt");
  if (/Disallow:\s*\/(auth|recipient)(\/|\s|$)/i.test(robots)) {
    throw new Error("Auth/reveal crawl blocks prevent crawlers from observing page-level noindex.");
  }
  if (!/Disallow:\s*\/customer\//i.test(robots) || !/Disallow:\s*\/admin\//i.test(robots)) {
    throw new Error("Customer and admin areas should remain crawl-disallowed pending route-level indexing policy.");
  }
});

Deno.test("PWA manifest declares the Nigeria-first locale", async () => {
  const manifest = JSON.parse(await read("../../manifest.json"));
  if (manifest.lang !== "en-NG") throw new Error("Manifest locale should remain en-NG.");
  if (manifest.start_url !== "/" || manifest.scope !== "/") {
    throw new Error("Manifest must retain the public root as its install scope.");
  }
});
