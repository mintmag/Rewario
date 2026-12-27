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

Deno.test("SEO metadata does not publish an SSO-protected preview host as canonical", async () => {
  const html = await read("../../index.html");
  const robots = await read("../../robots.txt");
  if (html.includes("rewario.vercel.app") || robots.includes("rewario.vercel.app")) {
    throw new Error("Do not publish a protected Vercel deployment host as a canonical or sitemap origin.");
  }
  if (/<link rel="canonical"/i.test(html) || /<meta property="og:url"/i.test(html)) {
    throw new Error("Canonical URLs must wait until a public custom domain is configured.");
  }
  if (!robots.includes("Disallow: /merchant-portal/") ||
      !robots.includes("Disallow: /supplier-portal/")) {
    throw new Error("Private partner portals must remain crawl-disallowed.");
  }
});

Deno.test("homepage has consistent social-sharing metadata", async () => {
  const html = await read("../../index.html");
  for (const token of [
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Rewario">',
    '<meta property="og:title" content="Rewario — Make Every Gift Personal">',
    '<meta property="og:description" content="Rewario makes digital gifting and thoughtful physical surprises more personal. Send value, let recipients choose, and make every moment count.">',
    '<meta name="twitter:card" content="summary">',
  ]) {
    if (!html.includes(token)) throw new Error(`Missing social metadata: ${token}`);
  }
});

Deno.test("every HTML page uses the shared Rewario browser favicon", async () => {
  const root = new URL("../../", import.meta.url).pathname;
  const pages: string[] = [];
  async function collect(directory: string): Promise<void> {
    for await (const entry of Deno.readDir(directory)) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory) await collect(path);
      else if (entry.isFile && entry.name.endsWith(".html")) pages.push(path);
    }
  }
  await collect(root);
  if (pages.length < 50) throw new Error("Expected the full Rewario HTML page inventory.");
  for (const path of pages) {
    const html = await Deno.readTextFile(path);
    if (!/<link rel="icon" type="image\/svg\+xml" href="\/assets\/images\/icons\/app-icon\.svg\?v=20261227">/i.test(html)) {
      throw new Error(`Page is missing the shared Rewario favicon: ${path.replace(root, "")}`);
    }
  }
});
