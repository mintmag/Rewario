# Stage 9.5.41 — Browser Runtime Configuration and Authentication Foundation

## Delivered
- Adds a public runtime configuration file for the Supabase project URL and publishable key.
- Validates HTTPS project origins; HTTP is permitted only for localhost development.
- Rejects URL credentials, query strings, fragments and paths.
- Accepts modern `sb_publishable_` keys and legacy JWT anon keys only; rejects `sb_secret_` and privileged JWT roles.
- Adds a singleton browser client using pinned `@supabase/supabase-js@2.120.1`, persisted sessions, automatic token refresh, URL session detection and PKCE.
- Adds customer authentication operations: sign-up, password sign-in, local sign-out, verified user lookup, password reset, password update and auth-state subscription.
- Explicitly prohibits using editable user metadata as an authorization source.

## Configuration
Edit `js/runtime-config.js` and populate:
- `supabaseUrl`: the Supabase Project URL.
- `supabasePublishableKey`: the project's publishable key (or legacy anon key while migrating).

These are public browser settings. Never place a service-role/secret key, payment secret, webhook secret or provider credential in frontend files.

## Scope and safety
- No actual project credentials have been committed.
- No Supabase dashboard settings, Auth providers, redirect allow-lists, secrets or live data have been changed.
- The customer-facing shell and sign-in screens still need to be connected in a later stage.
