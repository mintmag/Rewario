# Stage 9.5.96 — Payment Initiation Ambiguity and Retry Audit

## Status

Read-only source audit. No payment runtime code, database schema, provider settings, secrets, production data or live Supabase resources were changed.

## Scope inspected

- `supabase/functions/create-payment/index.ts`
- `supabase/functions/_shared/idempotency.ts`
- `supabase/functions/_shared/persistent-stores.ts`
- `supabase/migrations/006_transactions_and_payments.sql`
- `supabase/migrations/007_digital_gifts.sql`
- `supabase/migrations/026_payment_integrity_controls.sql`
- `supabase/migrations/029_atomic_rate_limit_and_idempotency.sql`
- `supabase/functions/paystack-webhook/index.ts`
- `supabase/functions/flutterwave-webhook/index.ts`
- `supabase/migrations/030_atomic_paystack_gift_funding.sql`
- `supabase/migrations/033_atomic_flutterwave_gift_funding.sql`

## Existing safeguards confirmed

1. Payment creation requires an authenticated, email-verified user.
2. The browser cannot submit the authoritative amount, currency, sender identity or customer email.
3. The create-payment endpoint requires an idempotency key and fingerprints the request.
4. Idempotency storage is persistent and uses a database claim token and five-minute processing lease.
5. Existing gift payments are looked up and reused before a new payment is created.
6. A payment's provider assignment and provider reference are protected by database integrity controls.
7. The gift's `payment_transaction_id` is unique, and the linking update only succeeds if the gift is still unlinked or already linked to that same payment.
8. Provider checkout is initialized with Rewario's generated merchant reference; retries are designed to reuse the original reference.
9. Paystack and Flutterwave funding RPCs lock the payment and gift, verify the trusted server-side payment data, issue value through an idempotent ledger key and return a read-only replay for an already funded payment.

These controls are meaningful foundations. They do not yet prove end-to-end exactly-once customer payment initiation or complete recovery from every ambiguous network outcome.

## Findings requiring implementation

### 1. Payment creation is a multi-step workflow, not one atomic database operation

The Edge Function currently:
1. Inserts a payment transaction.
2. Sets its provider reference in a separate update.
3. Links the gift in a separate update.
4. Changes the payment from `created` to `pending`.
5. Calls the provider to initialize checkout.
6. Persists the checkout URL and provider summary in a separate update.
7. Completes the idempotency response record.

A process or network interruption can occur between any two steps. The existing recovery reads are useful, but there is no single database operation that atomically reserves one payment attempt for a gift and returns the same reservation to all competing requests.

**Required correction:** introduce a narrowly scoped database RPC for payment-attempt reservation and gift linkage. It must lock the gift row, validate owner and lifecycle, reuse an existing compatible active payment, or create and link exactly one new payment row in the same transaction. It must return the immutable provider assignment, reference, amount and payment ID. Provider network calls must remain outside the database transaction.

The database must be the concurrency authority; a client-side lock or Edge Function process-local mutex is insufficient.

### 2. Ambiguous payment-row insert response can poison the request idempotency key

The create-payment function sets `paymentMayHaveCommitted` only after it receives a successful inserted row. If the database commits the insert but the response is lost or the client reports an ambiguous error, the catch path can mark the request idempotency record failed even though the payment row may exist.

The later gift lookup can potentially recover the row when a new idempotency key is used, but reusing the original key returns the stored failed-operation result. This creates avoidable customer retry friction and requires careful reconciliation.

**Required correction:** make reservation recoverable by a stable gift/payment-attempt identity independent of the HTTP response. An ambiguous insert result must be resolved by querying that stable identity before marking the operation failed. The same request key must remain safely retryable while the outcome is unknown. Do not mark an operation terminally failed merely because the caller did not receive the database response.

### 3. Provider checkout initialization and persistence can be interrupted

The provider may accept checkout initialization while the Edge Function loses the response, or Rewario may receive a checkout URL but fail to persist it. The function already retries with the original payment reference and stores a checkout URL when available. However, the provider-specific semantics for repeating initialization with the same reference must be verified and covered by sandbox tests.

**Required correction:** define and test provider-specific same-reference behavior. Persist an explicit checkout-initialization state and attempt metadata without storing secrets. If the outcome is ambiguous, reconcile with the same provider/reference where supported; do not create a new payment reference or switch providers. Do not assume a repeated initialize request is harmless without provider evidence.

### 4. The five-minute HTTP idempotency lease and payment-event lease solve different problems

Migration 029 protects an idempotent API operation with a claim token and a five-minute lease. Payment webhook event processing in migration 006 still has no lease, claim token or attempt counter as of Stage 9.5.94.

A recovered create-payment HTTP request does not recover a webhook worker left in `processing`. These are separate state machines and both need their own atomic database ownership rules.

**Required correction:** complete the payment-event claim/recovery migration and webhook integration specified in Stage 9.5.92. Do not reuse the idempotency table's RPCs or assume the API request lease can recover provider webhook events.

## Required concurrency and fault-injection tests

The implementation must prove the following against PostgreSQL and provider sandboxes:

1. Two simultaneous create-payment requests for the same gift with different idempotency keys reserve exactly one active payment attempt.
2. Two simultaneous requests with the same idempotency key receive one consistent result; the other cannot initialize a second checkout.
3. A database insert commits but its response is lost; retry with the same key recovers the same payment ID and reference.
4. Gift-link update response is lost; retry recovers the already linked payment.
5. Provider accepts checkout initialization but Rewario loses the response; retry/reconciliation does not create a second charge or a new reference.
6. Provider returns checkout URL but persistence fails; recovery reuses the original payment identity and provider.
7. An expired idempotency lease cannot let an old worker overwrite a newer claim.
8. An event worker crashes before provider verification, after verification, after atomic funding, after gift activation, and before event completion; replay/reconciliation converges without duplicate value.
9. A confirmed payment cannot be converted to failed because a downstream audit, activation or notification step failed.
10. Unresolved ambiguous outcomes remain visible and are assigned to automated reconciliation or an operations queue.

## Customer-facing status requirements

- Never tell the customer to pay again while the first attempt is unresolved.
- Preserve the original provider and reference for an in-flight or ambiguous payment.
- Distinguish checkout not created, awaiting customer action, provider confirmation pending, payment confirmed, payment failed by trusted evidence, and gift fulfilment pending.
- A timeout is an unknown outcome until independently reconciled; it is not proof of a failed payment.
- Provide a safe “check payment status” path that verifies the existing attempt rather than creating a new one.

## Release boundary

This audit is not a production-readiness approval. The reservation RPC, provider-specific checkout recovery, event lease migration, PostgreSQL concurrency tests, sandbox fault-injection tests and clean full migration bootstrap remain required. No live payment or production database changes were performed.
