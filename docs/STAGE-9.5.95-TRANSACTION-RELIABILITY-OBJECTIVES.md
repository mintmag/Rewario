# Stage 9.5.95 — Transaction Reliability Objectives and Failure-Control Policy

## Status

Architecture and acceptance contract only. This document does not change payment runtime code, database schema, provider configuration, credentials, or production settings.

## Objective

Rewario must make valid customer payment attempts highly reliable while preserving strict financial correctness. The engineering objective is to minimise avoidable failures and ensure that interruptions do not become lost payments, duplicate charges, duplicate value issuance, or permanently stuck transactions.

A literal zero-failure guarantee is not technically credible. Rewario depends on customer networks and devices, banks, card schemes, USSD/bank-transfer rails, Paystack, Flutterwave, Supabase, DNS and other infrastructure outside its control. Reliability must therefore be measured, actively managed and continuously improved.

## Define the denominator before reporting a failure rate

Payment outcomes must be classified separately. Do not combine these categories into one headline percentage:

1. **Customer/bank outcome:** customer cancellation, insufficient funds, issuer decline, expired authorisation or customer abandonment.
2. **Provider/rail outcome:** provider outage, bank/rail unavailability, provider timeout or delayed provider confirmation.
3. **Rewario-controlled failure:** invalid routing/configuration, application defect, unhandled exception, database failure, incorrect amount/currency/reference handling, or failed internal state transition.
4. **Pending/unknown:** no trustworthy final result yet. This is not a success and must not be prematurely recorded as a failure.
5. **Fulfilment delay:** payment is confirmed but a downstream gift activation, notification or other fulfilment step is incomplete. Keep this separate from payment collection success.

Report at least:
- Provider-confirmed success rate among eligible attempts.
- Rewario-controlled failure rate among eligible attempts.
- Provider/bank decline and availability rates by provider and payment method.
- Pending/unknown rate and age distribution.
- Confirmed provider payments not yet reflected in the Rewario ledger.
- Duplicate charge, duplicate funding and ledger reconciliation discrepancy counts.
- Median and p95 time from initiation to confirmed outcome and from confirmation to value issuance.

Never improve a reported rate by excluding unresolved attempts, silently reclassifying errors, or counting a timeout as a decline.

## Financial invariants — non-negotiable

- A browser redirect, client callback, webhook payload or customer screenshot is not proof of payment.
- Verify payment independently with the provider using the immutable Rewario merchant reference.
- Match provider, reference, exact amount in integer minor units, currency, customer identity and transaction purpose before funding.
- A provider transaction remains bound to its originally assigned provider. No silent Paystack-to-Flutterwave switching.
- A payment may issue value at most once. Existing provider-specific atomic funding RPCs remain the ledger idempotency boundary.
- A successful provider payment must never be converted to a terminal customer-facing failure merely because Rewario timed out while processing it.
- If the result is ambiguous, preserve a pending/reconciliation state and query the same provider/reference. Do not create a second charge to fix an uncertain first attempt.
- Retrying an operation must reuse its stable idempotency identity. Never blindly retry a non-idempotent provider request after an ambiguous network outcome.
- Gift activation and notifications are separate idempotent fulfilment steps. A payment must not be charged again because notification or activation is delayed.
- All money remains integer minor units (NGN kobo for the initial rollout).

## Required reliability controls

### 1. Payment-event ownership and recovery

Implement the Stage 9.5.92 payment-event recovery contract as a coordinated database migration, RPC layer and webhook integration:
- Atomic database-clock claim with one current owner.
- Bounded lease and high-entropy claim token.
- Attempt counter and bounded retry/backoff.
- Completion and failure transitions fenced by the current claim token.
- Expired-lease recovery without allowing an old worker to mutate a newer worker's claim.
- Terminal processed and ignored states remain immutable.
- processed_at is set only for successful terminal processing; failed-attempt timestamps remain separate.
- Concurrent delivery, stale worker, lease expiry and crash-after-funding scenarios are tested against PostgreSQL.

Do not implement claim-token logic only in Edge Functions. Database constraints and RPCs must enforce ownership atomically.

### 2. Reconciliation

Add a trusted scheduled reconciliation process that:
- Finds pending/processing payments beyond a defined age threshold.
- Queries only the provider already assigned to the payment.
- Re-verifies against the immutable Rewario reference and exact transaction details.
- Reuses existing atomic funding and gift-activation operations.
- Records a durable audit trail and outcome.
- Escalates unresolved provider ambiguity to an operations queue rather than guessing.

The reconciliation worker must be idempotent, rate-limited, bounded and observable. It must not issue value based only on local status or an unverified webhook.

### 3. Provider resilience

- Keep Paystack primary and Flutterwave explicitly configured as a separate backup route.
- Use provider health checks and circuit-breaker behaviour for new payment attempts where safe.
- Do not move an in-flight or ambiguous transaction to another provider.
- Expose maintenance/availability state to routing and customer messaging.
- Keep provider credentials in Edge Function secrets, never in the client or repository.
- Review provider-specific limits, supported methods, settlement/reversal behaviour and webhook retry semantics before activation.

### 4. Database and application resilience

- Keep payment creation, payment verification, funding and event transitions short and transactionally safe.
- Use database uniqueness constraints and atomic RPCs for financial invariants.
- Apply bounded timeouts, safe retries with jitter for transient errors, and backpressure.
- Do not retry validation failures, mismatched amounts, invalid signatures or terminal declines as if they were transient.
- Monitor connection saturation, database latency, Edge Function errors, rate limits and provider API latency.
- Keep customer-facing status truthful: pending, confirmed, failed, cancelled and fulfilment pending must not be conflated.

### 5. Observability and operations

Every attempt needs a correlation path across:
- Rewario payment transaction ID and merchant reference.
- Provider and provider transaction/reference IDs.
- Payment-event ID and processing attempt.
- Funding ledger entry and gift/order reference.
- Request/correlation ID and audit event.

Logs and metrics must exclude secrets, full payment credentials, reveal PINs, redemption secrets and unnecessary personal data.

Provide alerts for:
- Provider-confirmed success with no matching Rewario funding.
- A payment event whose lease expires repeatedly or reaches its retry limit.
- A pending payment older than its threshold.
- Sudden provider/method-specific decline or timeout spikes.
- Database errors, webhook signature failures and reconciliation backlog growth.
- Any duplicate funding, duplicate debit or ledger invariant violation.

## Provisional release gates

Before real customer payments are enabled:
1. Full clean-database migration bootstrap passes on the pinned Supabase CLI and PostgreSQL version.
2. Both provider webhook suites pass signature, replay, duplicate, mismatch, transient failure and stale-worker tests.
3. Concurrent payment confirmation proves exactly one ledger issuance.
4. Crash injection after provider verification, after funding, after gift activation and before event completion proves safe recovery.
5. Reconciliation tests recover delayed/missing webhooks without duplicate value.
6. Provider sandbox end-to-end tests cover each enabled payment method.
7. Alerts, dashboards, runbooks and manual exception handling are ready.
8. Production configuration, secrets, provider routes and deployment receive a separate release review.

## Initial operational targets

These are engineering targets to validate during staged testing and controlled rollout, not claims about current performance:
- Zero duplicate funding or duplicate ledger issuance.
- Zero confirmed provider-success payments silently discarded.
- 100% of payment outcomes eventually reconciled to a trustworthy terminal state or an explicitly owned manual exception.
- At least 99.9% of eligible, non-declined payment attempts complete Rewario-controlled processing without an internal application/database failure, measured over a rolling 30-day window once sample volume is meaningful.
- Alert on unresolved pending payments older than five minutes; target automated recovery or an assigned operations exception within fifteen minutes, subject to provider availability.
- Publish separate success and failure rates by provider, payment method, outcome class and time window.

Do not claim these targets are achieved until production telemetry and independent reconciliation evidence support them. Low sample sizes must be labelled.

## Current implementation gap

As of Stage 9.5.94:
- Paystack and Flutterwave webhook handlers persist checked failure transitions.
- Successful event completion writes processed_at.
- Event ownership is still a direct status update from recorded/failed to processing.
- Duplicate events already marked processing are acknowledged with HTTP 202.
- There is no lease expiry, claim token, attempt counter or stale-processing recovery in migration 006.
- Therefore a worker interrupted after claiming an event can leave it in processing indefinitely; a later provider retry can be acknowledged without recovering the event.

The Stage 9.5.92 recovery contract is the design basis for closing this gap. The implementation must include a new CLI-generated migration, database RPCs, Edge Function integration, PostgreSQL concurrency/recovery tests and full-chain bootstrap validation.

## Safety boundary

This work remains repository/CI-only until the complete migration chain and integration suite pass and a separate production release decision is made. Do not apply experimental DDL to the connected production Supabase project, activate provider routes, deploy secrets, or make live payment attempts as part of this stage.
