# Stage 9.5.67 — Customer Profile Service Hardening

## Changes
- Profile authentication now calls `getUser()` on the exact Supabase client injected into the profile service. Auth identity and profile database operations therefore share the same client/session context.
- The service rejects missing authenticated users and scopes both reads and updates to the verified user's ID.
- Profile update fields remain explicitly allow-listed. Submitted IDs, roles and other arbitrary properties are never forwarded to the database.
- Optional first and last names accept genuinely blank values but reject whitespace-only values instead of silently clearing them.
- Nigerian phone normalization, language validation and time-zone validation remain enforced.

## Regression coverage
- Added `js/profile-service.test.js` for authenticated reads, authenticated updates, field allow-listing, phone normalization, invalid input and unauthenticated access.
- Added `.github/workflows/profile-tests.yml` to type-check and run the profile service regression tests on relevant pull-request and branch changes.

## Operational boundary
This stage changes application code and CI only. It does not apply migrations to the connected Supabase project, deploy Edge Functions, or activate providers.
