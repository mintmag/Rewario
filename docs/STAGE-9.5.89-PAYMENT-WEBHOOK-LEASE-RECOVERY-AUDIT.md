# Stage 9.5.89 — Payment webhook recovery and processing-lease audit

## Scope reviewed

Source-only review of:

- `supabase/migrations/006_transactions_and_payments.sql`
- `supabase/migrations/030_atomic_paystack_gift_funding.sql`
- `supabase/migrations/033_atomic_flutterwave_gift_funding.sql`
- `supabase/migrations/034_secure_paid_gift_activation.sql`
- `supabase/functions/paystack-webhook/index.ts`
- `supabase/functions/flutterwave-webhook/index.ts`
- `supabase/functions/verify-payment/index.ts`
- `supabase/functions/_shared/gift-activation.ts`

No live database or provider credentials were accessed.

## Positive controls confirmed in source

1. Payment verification is server-to-server. The browser callback is not treated as proof.
2. Paystack and Flutterwave have separate provider adapters and separate atomic funding RPCs.
3. The funding RPC locks the payment and gift, checks provider/reference/amount/currency/customer email against the immutable local transaction, and issues gift value through an idempotent ledger key.
4. Repeated funding calls for a succeeded payment validate the existing gift and issuance ledger entry and return a read-only replay.
5. Gift activation separately checks the succeeded payment, gift association, amount/currency and issuance ledger entry.
6. Credential activation replaces placeholder hashes and writes an encrypted credential outbox in the same database transaction. Repeated activation returns the existing outbox instead of replacing credentials.
7. Webhook handlers verify provider signatures, independently query the provider, compare verified transaction details, and use atomic database funding functions.

These are source-level findings, not proof of deployed runtime behaviour.

## Finding: webhook event can remain stuck in processing

Both webhook handlers use the following event lifecycle:

- Insert a `payment_events` row as `recorded`.
- Atomically change `recorded` (or `failed`) to `processing`.
- Return HTTP 202 for a duplicate event already marked `processing`.
- After processing, change it to `processed`; on a caught error, change it to `failed`.

The reviewed `payment_events` schema in migration 006 has a `processing_status` field and timestamps, but no processing lease expiry, claim token, or attempt counter. In the reviewed webhook code, a duplicate event found in `processing` is returned as in-progress without checking how long it has remained there.

If an invocation terminates after setting `processing` but before recording `processed` or `failed` (for example, an abrupt runtime termination), subsequent provider retries can continue receiving 202 indefinitely for that event. The customer-initiated `verify-payment` path may recover the underlying payment when the customer retries, but the webhook event itself has no visible stale-claim recovery path in the reviewed source.

This is a recoverability/availability gap, not evidence of unauthorised access or a confirmed live payment loss. The atomic funding RPCs provide an important idempotent financial boundary and must remain unchanged in purpose.

## Required correction

Implement a database-backed, compare-and-set processing lease for payment events. Do not simply reset every old `processing` row: an invocation may still be working, and an uncoordinated reset could create competing workers.

The design should include:

1. A forward-only migration adding explicit claim metadata, such as `processing_started_at`, `processing_lease_expires_at`, `processing_attempt`, and a high-entropy `processing_claim_token`.
2. A restricted SECURITY DEFINER claim RPC that takes the provider/event identity, atomically claims a new `recorded`/retryable `failed` event or reclaims an expired lease, and returns the claim token and attempt.
3. A bounded lease duration and explicit retry policy. A retry must not be allowed to reclaim a still-valid lease.
4. Completion/failure updates constrained by event ID, claim token, and current `processing` state. A stale worker must not overwrite a newer worker's result.
5. Safe handling of duplicate provider event IDs that are already `processed` or `ignored`.
6. Both Paystack and Flutterwave handlers use the same claim/complete/fail contract.
7. The funding RPC remains the final financial idempotency boundary; no lease retry can issue a second gift credit.
8. Tests for concurrent claims, active lease rejection, expired lease reclaim, stale worker completion rejection, provider-event collision, failure retry, and successful duplicate replay.
9. Full local Supabase migration-chain execution and integration tests before the PR is marked ready.

A lease must be long enough for provider verification and activation, or be safely renewable with the same claim token. Use a fencing token/attempt number so a late worker cannot mark a newer attempt complete.

## Release gate

- Do not change live Supabase.
- Do not edit historical migrations 006, 030, 033, or 034.
- Generate a new migration with the pinned Supabase CLI.
- Test both webhook handlers and database RPCs against a disposable local Supabase stack.
- Preserve the existing atomic ledger, payment/provider matching, activation, and encrypted credential outbox guarantees.
- Keep PR #1 draft and unmerged until the recovery tests and complete migration chain pass.

## Validation limitation

This is a source audit only. The current execution environment does not provide the Supabase CLI, Docker, or PostgreSQL client needed to generate and run the forward migration and integration tests. No unverified SQL migration has been committed and no live Supabase operation was performed.
