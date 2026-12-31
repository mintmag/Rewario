# Stage 9.5.68 — Customer session lifecycle hardening

## Scope
This stage strengthens authenticated customer page behavior without changing the database or deploying anything.

## Changes
- Added `js/session-guard.js` with verified-user lookup and an explicit sign-out subscription helper.
- The dashboard now redirects only on the explicit `SIGNED_OUT` event. It no longer treats every auth event with a null session as proof of sign-out, avoiding premature redirects during initial session restoration.
- The profile page verifies the current Supabase user before loading or revealing profile fields, redirects unauthenticated visitors to sign-in, and watches for explicit sign-out while open.
- Added regression tests for verified identity, missing/error sessions, ignored initial/refresh events, explicit sign-out, and subscription cleanup.

## Security boundaries
- Supabase Auth remains the source of authenticated identity.
- Database row ownership and authorization remain enforced by RLS and server-side checks.
- No privileged key, live migration, production secret, provider activation, or deployment is involved.

## Validation
- The dedicated Deno session-guard tests run in the Shared Infrastructure Tests workflow.
- Browser JavaScript syntax is checked by the existing shared workflow.
