# Stage 9.5.90 — Payment webhook event lifecycle and recovery audit

**Status:** Source audit and implementation gate. No runtime code or database schema changed in this stage.

## Scope reviewed

- `supabase/migrations/006_transactions_and_payments.sql`
- `supabase/functions/paystack-webhook/index.ts`
- `supabase/functions/flutterwave-webhook/index.ts`
- `supabase/functions/verify-payment/index.ts`
- `supabase/migrations/029_atomic_rate_limit_and_idempotency.sql` as an existing lease/idempotency design reference

## Findings

### 1. Stale processing events have no reclaim path

Migration 006 defines `payment_events.processing_status` with the states `recorded`, `processing`, `processed`, `ignored`, and `failed`. It does not define a processing lease expiry, claim token, or attempt counter.

Both webhook handlers:
1. Insert a new event as `recorded`.
2. Change it to `processing` using a conditional status update.
3. Return HTTP 202 when a duplicate event is already `processing`.
4. Change the event to `processed` or `failed` when the handler reaches those paths.

If an invocation terminates after the status becomes `processing` and before a terminal update succeeds, a later duplicate can continue receiving HTTP 202. The reviewed handlers have no stale-claim detection or safe reclaim mechanism.

This is a source-level recoverability/availability defect. It is not evidence of a live payment loss, unauthorised funding, or a deployed production vulnerability.

### 2. Completion timestamp is not maintained by the webhook handlers

Migration 006 defines `payment_events.processed_at`, but the Paystack and Flutterwave webhook completion updates shown in the reviewed handlers update only `processing_status`. They do not set `processed_at`.

The event lifecycle should record a database-generated completion timestamp when a successfully processed event transitions to `processed`. The same semantic rule should be applied consistently to any other code path that marks payment events processed. Failed and ignored events should not be mislabeled as successful processing.

### 3. Existing financial idempotency remains an important independent control

The payment funding RPCs remain the financial idempotency boundary. Webhook claim recovery must not replace or weaken those RPCs. A recovered webhook must independently verify the provider transaction and call the same atomic funding RPC; replay must remain safe.

Migration 029's existing idempotency design demonstrates useful patterns—database-issued leases, claim tokens, and claim-owned completion—but payment-event processing needs its own schema and state contract. It must not reuse the unrelated idempotency table without an explicit domain design.

## Required forward-only correction

A future migration should add, at minimum:

- `processing_started_at TIMESTAMPTZ`
- `processing_lease_expires_at TIMESTAMPTZ`
- `processing_attempt INTEGER NOT NULL DEFAULT 0`
- `processing_claim_token UUID`

A restricted atomic claim RPC should:
- Claim a new `recorded` event.
- Reclaim a `failed` event only under the defined retry policy.
- Reclaim a `processing` event only after its lease has expired.
- Reject a currently active lease.
- Issue a new unpredictable claim token and increment the attempt count atomically.
- Return the claim result and token to the worker without exposing privileged table access.

Completion and failure operations must be fenced by event ID, claim token, and current processing state. A stale worker must not be able to complete or fail an event after a newer worker has acquired it. Successful completion must set `processed_at` using database time and clear lease ownership. Failure must also be claim-owned and must not overwrite a newer claim.

Paystack and Flutterwave should use the same event-claim contract while retaining their provider-specific signature checks, independent provider verification, payment matching, atomic funding RPCs, gift activation and audit records.

## Required regression coverage

1. First claim of a recorded event succeeds.
2. Concurrent second claim cannot acquire an active lease.
3. Expired lease can be reclaimed with a different token.
4. Attempt count increments on reclaim.
5. Previous token cannot complete after reclaim.
6. Previous token cannot mark the new worker's claim failed.
7. New token can complete and sets `processed_at`.
8. Failed event retry follows the explicit retry policy.
9. Processed event replay does not execute funding twice.
10. Provider event-ID collision across different payment/event identities fails closed.
11. Paystack and Flutterwave share the same lifecycle semantics.
12. Untrusted roles cannot execute claim, completion or failure RPCs directly.

The full migration chain must be applied to a clean disposable PostgreSQL/Supabase stack, and the tests above must pass before this correction is considered complete.

## Implementation gate

The local environment previously lacked the Supabase CLI, Docker and PostgreSQL client, and outbound DNS/network access prevented installing the CLI. The Supabase skill requires creating migration files with `supabase migration new <name>`; therefore no migration filename has been invented and no partial webhook code depending on absent database columns/RPCs has been committed.

The repository's `.github/workflows/full-supabase-bootstrap.yml` already starts a clean local Supabase stack and applies the full migration chain on migration changes. The corrective migration and SQL regression test should be added together, then validated by that workflow before any live deployment is considered.

## Safety boundary

- No live Supabase migration or SQL mutation was run.
- No provider credentials, payment records or customer data were accessed.
- No production webhook was invoked.
- No change was made to payment funding or ledger logic.
- PR #1 remains draft and unmerged.
