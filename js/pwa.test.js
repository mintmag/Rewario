Deno.test("PWA manifest has a standalone app identity and safe theme", async () => {
  const manifest = JSON.parse(await Deno.readTextFile(new URL("../manifest.json", import.meta.url)));
  if (manifest.display !== "standalone") throw new Error("PWA display mode must be standalone.");
  if (manifest.theme_color !== "#720D25") throw new Error("Unexpected Rewario theme colour.");
  if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) throw new Error("PWA icon is required.");
  if (manifest.icons.some((icon) => /ribbon|monogram/i.test(icon.src))) throw new Error("The app icon must remain a plain seal.");
});
Deno.test("service worker never caches private customer or admin pages", async () => {
  const worker = await Deno.readTextFile(new URL("../service-worker.js", import.meta.url));
  if (!worker.includes('url.pathname.startsWith("/customer/")')) throw new Error("Customer routes must be network-only.");
  if (!worker.includes('url.pathname.startsWith("/admin/")')) throw new Error("Admin routes must be network-only.");
  if (!worker.includes('caches.match("/offline.html")')) throw new Error("Offline fallback is required.");
});
Deno.test("service worker bypasses backend API requests", async () => {
  const worker = await Deno.readTextFile(new URL("../service-worker.js", import.meta.url));
  if (!worker.includes("/(functions|auth|rest|storage)")) throw new Error("Supabase API paths must bypass the cache.");
});
