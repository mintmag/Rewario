# Stage 9.5.181 — VTU customer purchase history and status checks

## Delivered

- Added the authenticated `vtu-history` Edge Function.
- Purchase history is scoped to the verified Supabase user and rate-limited.
- Customer output contains the transaction details required for support, with recipient phone numbers masked.
- Added a private customer purchase-history page at `customer/account/value-transactions.html`.
- Added pagination, status labels, responsive layout, session-expiry handling and a safe text-only DOM renderer.
- Added customer status re-query for reserved, processing and unknown purchases. Re-query always uses the original VTpass request reference and never submits a second purchase.
- Added links from Airtime & Data and Rewario Credit account pages.
- Added regression tests for customer ownership, private-page indexing, account navigation and safe rendering.

## Database and provider safeguards

- Migration 078 creates the server-managed VTU transaction record and ledger reservation/refund RPCs.
- The full migration workflow applies the migration chain to an isolated local Supabase stack and verifies the VTU table and RPC privilege boundaries.
- The VTpass adapter is server-only, sandbox-only and refuses live configuration.
- No provider secret is stored in the repository or browser code.

## Current limitations

- Airtime and data purchases remain unavailable to customers until the owner has an approved VTpass sandbox account, credentials are configured in Supabase Edge Function Secrets, and the remaining integration checks are green.
- No migration has been applied to the owner's hosted Supabase project.
- No live provider transaction, deployment or production activation has been performed.

## Verification

The GitHub Actions workflows validate migration bootstrap, SQL security smoke tests, Edge Function type-checking, browser JavaScript syntax, provider adapter behavior and customer page regression tests. Review the latest PR checks before treating the stage as complete.
