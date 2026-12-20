# Stage 9.5.124 — Atomic merchant onboarding and verification-case foundation

## Delivered
- Added migration 062 with private onboarding idempotency requests, merchant verification cases and private evidence metadata.
- Added a SECURITY DEFINER onboarding transaction that creates the pending merchant and its verification case atomically, records an immutable administrative audit event, and returns the original result for safe retries.
- Added a server endpoint that verifies the Rewario user JWT, checks `manage_marketplace` server-side, applies persistent rate limiting, validates a strict request schema, hashes the canonical payload and requires an idempotency UUID.
- Added an admin onboarding form for legal business name, customer-facing merchant name and optional HTTPS website.
- The browser retains the same idempotency key across retries of an unchanged payload, preventing duplicate merchant records after a network timeout.
- Added a SQL smoke test for RLS, client privilege revocation, service-role-only RPC execution, empty search_path, idempotency constraints and immutable audit protection.
- Updated the clean bootstrap and production smoke migration count to 62.

## Safety boundaries
- New merchants remain `pending`; verification remains `pending`; agreement remains `not_signed`; merchant account remains `pending`.
- Creating a record is not verification, contract execution, store activation, listing approval or permission to transact.
- Evidence table stores only private metadata and a private storage object reference. No upload bucket, signed upload, evidence review or customer-visible document route is enabled in this stage.
- Verification decisions, maker-checker approval, agreement lifecycle, store registration and listing publishing remain disabled until their own atomic audited workflows are implemented.
- The endpoint is global-scope only for now; delegated city/state merchant-management scopes are not yet supported.
- No production Supabase migration or deployment was performed.

## CI
- Merchant onboarding Edge Function is added to Deno type-check.
- Migration 062 and its SQL smoke test are included in the full isolated Supabase bootstrap.
- Admin browser JavaScript remains covered by the repository-wide syntax check.
