# Stage 9.5.238 — Authenticated Rewario Credit overview and ledger reads

## Implemented

- Added `customer-wallet-overview`, a JWT-authenticated read-only endpoint that derives ownership from verified Supabase Auth and returns only the customer's general NGN Rewario Credit account.
- Added `customer-wallet-transactions`, a JWT-authenticated paginated ledger endpoint. It first resolves the caller's general NGN account, then queries ledger rows constrained by both account ID and verified user ID.
- Both endpoints use the shared persistent per-user rate limiter and return no-store responses.
- Added a strict shared contract for page limits, account state and transaction projection. BIGINT monetary fields are returned as decimal strings; internal metadata, idempotency keys and reference IDs are not exposed.
- Connected the wallet frontend service and account page to the new endpoints. The page uses text nodes/textContent for transaction labels and amounts, and supports paginated history.
- Rewario Credit balance and history are now read-only. Top-ups remain disabled until the approved payment integration, payment verification, webhook and reconciliation paths are ready.

## Existing database security boundary

No migration was required. Migration 005 already enables RLS, revokes direct customer access to `credit_accounts` and `credit_ledger_entries`, and grants the trusted service role the read privileges needed by these endpoints. The functions authenticate the customer first, derive the user ID from the verified token and apply explicit owner/account filters to every query. The browser service never queries either financial table directly.

## Validation added

- Unit tests for strict pagination, NGN account projection, invalid values and bigint precision preservation.
- Customer regression tests for authenticated ownership, narrow ledger projection, no direct browser table access and disabled top-ups.
- Shared CI type-checks both Edge Functions and runs the new wallet tests.

## Release boundary

This stage adds read-only account access only. It does not create or credit accounts, change balances, post ledger entries, initiate top-ups, or enable any payment provider. No hosted Supabase migration or deployment was performed.
