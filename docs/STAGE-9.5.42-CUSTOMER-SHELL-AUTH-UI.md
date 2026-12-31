# Stage 9.5.42 — Customer Shell and Authentication UI

## Delivered
- Builds the public Rewario landing page using the burgundy, champagne-gold and warm-ivory visual system.
- Adds shared typography, layout, component and responsive styles.
- Adds customer sign-in, sign-up, email-confirmation callback, password recovery and password update pages.
- Connects forms to the shared Supabase Auth service with safe status/error text.
- Adds the authenticated customer dashboard shell and mounts the notification inbox only after a verified user lookup.
- Adds local sign-out and redirects unauthenticated visitors to sign-in.

## Auth configuration required before live use
In Supabase Auth URL Configuration, set the deployed website's Site URL and allow the exact callback and password-reset URLs. The repository does not change hosted settings. Email confirmation behavior depends on the Supabase project's Auth configuration.

## Security
- Browser code uses only the public publishable/anon key.
- Dashboard calls `auth.getUser()` before mounting customer data.
- User-editable metadata is never an authorization source.
- Database RLS and Edge Function authorization remain authoritative.
- Customer dashboard content is not cached by the service worker.
