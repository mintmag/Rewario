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

Deno.test("public sitemap is valid, canonical and excludes private or guest routes", async () => {
  const sitemap = await read("../../sitemap.xml");
  const homepage = await read("../../index.html");
  const robots = await read("../../robots.txt");
  const canonical = homepage.match(/<link rel="canonical" href="([^"]+)">/i)?.[1];
  if (canonical !== "https://rewario.vercel.app/") {
    throw new Error("Homepage canonical URL must match the verified Rewario Vercel domain.");
  }
  if (!sitemap.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">') ||
      !sitemap.includes(`<loc>${canonical}</loc>`) ||
      !sitemap.includes("<lastmod>2026-12-24</lastmod>")) {
    throw new Error("Sitemap must use the protocol namespace and publish the canonical homepage.");
  }
  if (/\/(auth|customer|admin|recipient|supplier-portal|merchant-portal)\//i.test(sitemap)) {
    throw new Error("Private, account, and guest-reveal routes must not be listed in the sitemap.");
  }
  if (!robots.includes("Sitemap: https://rewario.vercel.app/sitemap.xml")) {
    throw new Error("robots.txt must advertise the public sitemap.");
  }
});

Deno.test("homepage has consistent social-sharing metadata", async () => {
  const html = await read("../../index.html");
  for (const token of [
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Rewario">',
    '<meta property="og:title" content="Rewario — Make Every Gift Personal">',
    '<meta property="og:url" content="https://rewario.vercel.app/">',
    '<meta name="twitter:card" content="summary">',
  ]) {
    if (!html.includes(token)) throw new Error(`Missing social metadata: ${token}`);
  }
});
