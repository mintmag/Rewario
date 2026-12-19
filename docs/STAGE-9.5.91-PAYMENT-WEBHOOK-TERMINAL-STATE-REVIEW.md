# Rewario — Stage 9.5.91
## Payment webhook terminal-state and timestamp consistency review

**Scope:** Source-only review of the Paystack and Flutterwave webhook handlers and the payment-event schema on the development branch.

**Status:** Findings documented. No application or database behavior changed in this stage.

## Confirmed findings

### 1. Successful terminal transitions do not populate `processed_at`

The payment-event table created by migration 006 includes a nullable `processed_at TIMESTAMPTZ` column. Both webhook handlers transition an event to `processed` by updating only `processing_status`. The successful terminal transition therefore leaves the event's existing `processed_at` value unchanged (normally NULL).

This weakens operational observability: event status says processing completed, while the completion timestamp is absent. It also prevents reliable duration and processing-latency reporting from that column.

### 2. Failure-transition writes are not consistently checked

Several mismatch and non-success branches issue an update to `processing_status = 'failed'` but do not inspect the Supabase update result. The catch blocks also attempt a failure update and intentionally preserve the original exception if the update throws. If a failure-state write is rejected or unavailable, the row can remain `processing`.

This is distinct from the stale-processing lease gap documented in Stage 9.5.89: it is a second path by which a webhook event can remain in a non-terminal state.

### 3. Terminal-state writes are not claim-fenced

The current success and failure updates constrain by event ID and `processing_status = 'processing'`, but not by a unique processing claim token. Once lease recovery is introduced, a delayed worker must not be able to complete or fail an event after another worker has reclaimed it. A status-only predicate will not provide that fencing guarantee.

## Required coordinated correction

1. Introduce a forward-only migration generated with the pinned Supabase CLI.
2. Add database-managed lease expiry, attempt count, and high-entropy claim token to payment events.
3. Implement a restricted atomic claim RPC for first claim, retryable failure, and expired-lease recovery.
4. Implement completion and failure RPCs that require the current claim token and reject stale workers.
5. Set `processed_at` from the database clock on successful terminal completion. Define and document whether failed attempts use a separate `last_attempt_finished_at` field rather than overloading `processed_at`.
6. Make both webhook handlers check and safely handle every claim/finish/fail RPC result.
7. Keep the existing provider verification and atomic funding RPCs as independent financial trust and idempotency boundaries.
8. Add SQL concurrency tests and Deno handler tests for both providers.

## Required regression cases

- Successful completion sets `processed_at` using database time.
- A rejected failure transition is surfaced and observable; it is not silently treated as persisted.
- A live lease cannot be claimed by a second worker.
- An expired lease can be reclaimed with a different claim token.
- A stale worker cannot mark a reclaimed event processed or failed.
- Duplicate provider events remain bound to the same transaction and event type.
- Repeated funding remains a read-only replay through the existing atomic funding RPC.
- Paystack and Flutterwave use the same event lifecycle contract.

## Validation and release boundary

This is a source review and design record only. No SQL was executed, no migration was created, no tests were run for this stage, no live Supabase object was changed, and no payment provider was called. The full migration chain must be applied to a clean isolated local Supabase stack and all relevant tests must pass before this correction is considered implementation-ready.

The existing PR remains draft and unmerged.
