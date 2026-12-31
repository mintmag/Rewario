# Rewario — Stage 9.5.94
## Payment webhook failure-transition persistence checks

**Status:** Implemented in both provider webhook handlers; awaiting CI verification.

### Change

Both `paystack-webhook` and `flutterwave-webhook` now route event failure transitions through a shared-in-handler helper that:

- Updates only the identified event while its state is still `processing`.
- Requests the updated row identity from PostgREST.
- Treats a database error or a zero-row update as an unconfirmed failure transition.
- Propagates an unconfirmed transition instead of returning a normal mismatch response as though the event had been marked failed.

The handler also explicitly rejects an absent event identity before beginning the processing-state transition.

### Why this matters

Previously, mismatch and provider-status branches issued a failure update but ignored its result. A failed database write could therefore leave the event in `processing` while the handler returned a response that did not make the persistence failure visible. The catch-path failure update was also best-effort and did not confirm that the row changed.

This change makes the handler require confirmation that the failure state was persisted. It does not make the transition claim-token fenced.

### Deliberate limits

- No migration, RPC, lease, claim token, attempt counter, or automatic stale-event recovery was added.
- Existing event status updates are still protected only by event ID and current `processing` status.
- This is not a substitute for Stage 9.5.92's database-backed claim/lease lifecycle.
- Payment verification, provider routing, funding RPCs, gift activation and notification behavior were not changed.
- No live Supabase schema or data was modified.

### Verification

The two webhook files were fetched again from GitHub after the commits and confirmed to contain the checked failure-transition helper. GitHub Actions verification for commit `019f5951077820bb79bfb4e4c90568b0961eb855` is pending at the time this note was written.
