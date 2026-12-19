# Rewario — Stage 9.5.92
## Payment-event recovery contract and migration compatibility assessment

**Scope:** Design assessment against the checked-in payment-event definition in migration 006, existing idempotency lease patterns in migration 029, and the current Paystack and Flutterwave webhook implementations.

**Status:** Contract and compatibility requirements documented. This stage does not change runtime behavior.

## Existing schema facts

Migration 006 defines `public.payment_events` with:
- UUID primary key and foreign keys to payment transaction/provider.
- Provider event identifier and idempotency key with partial unique indexes.
- Status values `recorded`, `processing`, `processed`, `ignored`, and `failed`.
- `received_at` and nullable `processed_at`.
- Sanitised JSON payload summary.

It does not define a processing start time, lease expiry, attempt counter, claim token, or last-attempt completion timestamp. The webhook handlers currently transition status using direct table updates.

Migration 029 provides a useful *conceptual* precedent for database-clock lease expiry, atomic claims, and claim-token ownership. Its idempotency table/RPC contract is not a drop-in fit for payment events: payment events have provider-scoped uniqueness, event-type/transaction collision checks, terminal `ignored`/ `processed` states, and a distinct audit lifecycle. Reusing the idempotency RPC unchanged would conflate two different records and invariants.

## Required event lifecycle contract

### Claimable states

- `recorded`: eligible for first claim.
- `failed`: eligible for a controlled retry, subject to a bounded retry policy.
- `processing` with an unexpired lease: not claimable.
- `processing` with an expired lease: eligible for atomic reclamation.
- `processed` and `ignored`: terminal and never claimable.

A claim operation must lock or atomically update exactly one event row, validate the expected provider/transaction/event identity, increment the attempt counter, assign a newly generated claim token, and calculate lease timestamps using PostgreSQL time. Concurrent claim attempts must yield at most one owner.

### Claim ownership and fencing

Every completion or failure operation must require:
- Event ID.
- Current claim token.
- Expected current processing state.

The database must reject an update when the token is stale, the lease is expired, the row is no longer processing, or the event is terminal. A reclaimed event receives a different token. A worker holding an older token cannot mutate the new worker's claim.

The token must be generated with a cryptographically secure source in the trusted server runtime, treated as secret operational state, never returned in public webhook responses, and never written to application logs.

### Timestamps and attempts

- `received_at` remains the original receipt timestamp and must not be rewritten on retry.
- `processing_started_at` records the latest successful claim start.
- `processing_lease_expires_at` is database-calculated and bounded.
- `processing_attempt` increments on each successful claim, including recovery.
- `processed_at` is set by the database on transition to `processed`.
- A separate `last_attempt_finished_at` records a failed attempt; it must not overload `processed_at`.
- Replays of terminal events must not alter terminal timestamps or attempt count.

### Retry policy

The implementation must explicitly define a maximum automatic attempt count and a bounded lease duration. It must not retry permanently invalid payment mismatches indefinitely. Transient provider/network/DB failures may be retried within the configured bound. Exhausted events require a separately authorised operational recovery path; no direct client table update is permitted.

## Financial safety invariants

1. Webhook signature verification remains mandatory before event processing.
2. Provider payment verification remains server-to-server.
3. The webhook payload remains non-authoritative for amount, currency, customer, and paid status.
4. Existing Paystack/Flutterwave atomic funding RPCs remain the ledger idempotency boundary.
5. Gift credential activation remains separately idempotent.
6. Event lease recovery must never itself issue value or mark a payment succeeded.
7. A crash after funding but before event completion is recovered by replaying the existing idempotent funding/activation operations and then completing the event under the current claim.
8. No provider failover is introduced by event recovery.

## Migration and access-control requirements

- Generate the forward-only migration with the pinned Supabase CLI in a working local environment.
- Add columns with safe defaults/nullability compatible with existing rows; do not reset all legacy `processing` rows to `recorded`.
- Add a partial index supporting stale processing lease lookup.
- Implement narrowly scoped SECURITY DEFINER RPCs with an empty search_path and fully qualified object references.
- Revoke direct execution from PUBLIC, anon, authenticated, and service_role as appropriate before granting only the trusted backend role the intended RPC calls.
- Keep direct table access denied to anon/authenticated and do not grant browser clients event lifecycle mutation privileges.
- Include explicit trigger-function ACL review where triggers are used.
- Add the new migration to the clean full-bootstrap workflow's regression checks.

## Required test matrix

| Scenario | Expected result |
|---|---|
| Two workers claim a recorded event concurrently | Exactly one acquires it |
| Second worker claims an active lease | Rejected as busy |
| Worker claims after lease expiry | New token and incremented attempt |
| Old worker completes after reclaim | Rejected; new claim unchanged |
| Old worker marks failed after reclaim | Rejected; new claim unchanged |
| Current owner completes successfully | Processed and processed_at set |
| Current owner fails transient attempt | Failed and last_attempt_finished_at set |
| Terminal event replay | No state/timestamp/attempt mutation |
| Provider event ID reused for another transaction/type | Fail closed |
| Maximum attempts reached | No automatic new claim |
| Funding RPC replay after prior success | Existing ledger result returned; no duplicate value |
| Paystack and Flutterwave | Same lifecycle semantics |

## Validation boundary

This is a design and source-compatibility assessment only. No migration was generated or applied, no SQL was executed, no webhook source was changed, no tests were run, and no live Supabase data was accessed or modified. Implementation remains blocked on a working local Supabase CLI/Docker/PostgreSQL validation environment.
