# Stage 9.5.98 — Atomic Gift Payment Reservation Design

## Status

Repository-only engineering design. This document does not change payment runtime code, database schema, provider configuration, secrets, live Supabase, or production payment behaviour.

## Why this stage is required

Stage 9.5.96 identified a payment-creation race: the Edge Function currently reads a gift and searches for an existing payment, then performs several separate writes. Two requests with different idempotency keys can both observe no payment before either creates one. The existing unique constraint on `digital_gifts.payment_transaction_id` prevents two gifts from pointing to the same payment; it does not, by itself, guarantee that two competing payment rows cannot be created for one gift.

The Stage 9.5.97 fix improves recovery when an insert response is ambiguous, but it does not close this concurrency window.

## Required database operation

Introduce one restricted SECURITY DEFINER RPC for gift-payment reservation. The RPC must perform all local reservation writes in one Postgres transaction and use an empty search_path.

Inputs should be limited to server-derived values:
- authenticated sender user ID (from the verified Edge Function auth context, never request JSON);
- gift ID;
- selected provider ID and provider configuration ID;
- server-validated payment method;
- server-derived idempotency hash;
- trusted customer email from the authenticated account.

The RPC must derive and validate the gift amount, currency, country and exponent from the locked gift row. It must not accept amount or currency as authoritative caller input.

## Transaction and locking contract

1. Lock the gift row with `SELECT ... FOR UPDATE`, scoped to both gift ID and sender user ID.
2. Reject missing, foreign-owned, cancelled, paid, activated, or otherwise non-payable gifts. Only the explicitly approved draft/payment-pending states may proceed.
3. Validate NGN and exponent 2, and verify the provider/configuration relationship, enabled state, maintenance state, country, currency, method, amount limits and routing policy again inside the transaction.
4. If the gift already references a payment, lock and validate that payment. Reuse it only when user, gift, amount, currency, method, provider assignment and lifecycle all match. Never replace its provider or merchant reference.
5. If the gift has no payment pointer, search for an existing compatible active payment for the same user, gift and purpose and lock it. This recovers a previously committed but not yet linked attempt.
6. If no compatible active payment exists, create exactly one payment row with a new server-generated merchant reference and set its provider reference to that same immutable reference in the same insert.
7. Link the gift to the payment and set the gift to payment_pending in the same transaction. The gift row lock serializes different idempotency keys for the same gift.
8. Return the single canonical payment row plus an explicit outcome such as created or reused. The Edge Function performs provider network initialization only after the RPC commits.

The RPC must never call a provider, issue gift value, mark a payment successful, or silently switch providers.

## Idempotency and uniqueness

- Keep the existing per-user idempotency uniqueness for individual API requests.
- Treat the gift row lock and its payment pointer as the cross-key concurrency boundary.
- Preserve the existing unique gift payment pointer.
- Consider a partial unique index for one active gift-purchase payment per gift only if its predicate matches all allowed lifecycle transitions and the data audit proves existing rows comply. Do not add a constraint blindly: failed/expired attempts and payment reattempt policy must be defined first.
- If an insert or RPC response is ambiguous, the caller must query by the stable gift/payment identity and original idempotency hash before deciding whether it can release or fail the idempotency claim.
- A reused payment must retain its original provider and merchant reference. A provider timeout is unknown, not permission to create a new charge.

## Edge Function integration

Replace the current read-then-insert-then-link sequence in `create-payment` with the atomic reservation RPC. Keep provider network calls outside the database transaction. Persist checkout details against the returned canonical payment row. If provider initialization is ambiguous, reconcile with the original provider and reference; do not select the backup provider automatically.

The RPC should return only fields required by the Edge Function. Do not return gift PIN hashes, redemption hashes, private recipient data, or other unrelated columns.

## Required regression coverage

The migration/bootstrap SQL tests and Edge Function tests must cover:

1. Two concurrent requests with different idempotency keys for the same gift: exactly one canonical payment row and one gift pointer.
2. Two concurrent requests with the same idempotency key: one claim owner and safe replay/in-progress response.
3. A committed payment insert whose response is lost: same gift and same key recover the original row.
4. A committed gift-link update whose response is lost: retry recovers the linked payment.
5. Existing active payment with a different requested provider: reject; never re-route.
6. Existing payment with amount, method, owner or gift mismatch: reject and alert.
7. Terminal failed/expired/cancelled attempts: behaviour follows an explicit retry policy and never overwrites historical records.
8. Invalid provider configuration or amount bounds: no payment row or gift transition is committed.
9. Direct execution denied to anon/authenticated; only service_role can execute the RPC.
10. Trigger and integrity constraints remain effective, and no gift value is issued by reservation.

## Release gates

- Apply the new migration to a clean PostgreSQL 16 bootstrap in CI.
- Run the full migration chain and all SQL smoke tests.
- Add a concurrent-session test that demonstrates row-lock serialization; a sequential test alone is insufficient evidence of race safety.
- Type-check all affected Edge Functions and run shared regression tests.
- Review function ownership, EXECUTE ACLs, default privileges, RLS interaction and search_path hardening.
- Keep the migration repository-only until all checks pass. Do not apply it to the connected live Supabase project as a way to generate or test the migration.

## Current limitation

The current work environment has not established a validated local Supabase CLI/PostgreSQL migration toolchain. The safe next step is to prepare the migration and concurrency test in the repository and validate them through the existing isolated PostgreSQL 16 CI bootstrap before any live database action. Do not claim concurrency safety until the database-level test passes.
