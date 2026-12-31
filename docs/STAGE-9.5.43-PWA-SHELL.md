# Stage 9.5.43 — Progressive Web App Shell

## Delivered
- Adds a valid installable PWA manifest with Rewario theme colours and a plain seal app icon (no R monogram or ribbon).
- Adds a root-scoped service worker and registration module.
- Pre-caches only the public shell and static assets.
- Keeps customer and admin pages network-only; no private dashboard content is cached or served offline.
- Bypasses Supabase Auth, Data API, Storage and Edge Function requests.
- Adds an offline fallback page, custom 404 page and crawler exclusions for private routes.

## Security boundaries
- Authenticated data and API responses are not cached.
- Non-GET requests are never intercepted.
- Cross-origin requests are left to the browser.
- The service worker does not change any backend or provider configuration.
