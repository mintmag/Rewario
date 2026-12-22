const CACHE_NAME = "rewario-public-shell-v1";
const SHELL_FILES = [
  "/",
  "/offline.html",
  "/css/main.css",
  "/css/variables.css",
  "/css/typography.css",
  "/css/layout.css",
  "/css/components.css",
  "/css/responsive.css",
  "/assets/images/icons/app-icon.svg",
  "/customer/support/help.html",
  "/customer/support/help.css",
  "/customer/support/help.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key.startsWith("rewario-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    ))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/(functions|auth|rest|storage)\/v1\//.test(url.pathname)) return;
  if (url.pathname.startsWith("/customer/") || url.pathname.startsWith("/admin/") || url.pathname.startsWith("/supplier-portal/") || url.pathname.startsWith("/recipient/")) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(request)) || (await caches.match("/offline.html")) || Response.error()));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok && url.pathname === "/") {
          const cache = await caches.open(CACHE_NAME);
          await cache.put("/", response.clone());
        }
        return response;
      } catch {
        return (await caches.match(request)) || (await caches.match("/")) || (await caches.match("/offline.html"));
      }
    })());
    return;
  }

  if (/\.(css|js|svg|png|webp|woff2?)$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      const network = fetch(request).then(async (response) => {
        if (response.ok && response.type === "basic" && !response.headers.has("Set-Cookie") &&
            !/no-store/i.test(response.headers.get("Cache-Control") || "")) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      }).catch(() => cached);
      return cached || await network;
    })());
  }
});
