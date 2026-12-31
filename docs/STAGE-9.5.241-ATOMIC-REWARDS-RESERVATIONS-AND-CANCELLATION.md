# Stage 9.5.241 — Atomic Rewards reservations and cancellation

## Existing architecture reused

This stage extends the existing `reward_redemptions`, `reward_catalogue_items`, `reward_accounts` and `reward_points_ledger` structures introduced in migration 017. It does not create a second Rewards balance or catalogue.

## Migration 107

Migration 107 adds:

- A private, one-to-one inventory reservation record for each redemption.
- An append-only Rewards redemption event log.
- A service-role-only atomic reservation RPC.
- A service-role-only idempotent cancellation/refund RPC.

### Reservation transaction

The reservation RPC serializes a user's points operations, locks the account and catalogue item, rechecks account status, active item status, schedule, Nigeria eligibility, finite stock, per-user limit and points balance. It then decrements finite stock, creates the redemption, posts the debit to the existing authoritative points ledger, marks the redemption `points_reserved`, and writes the audit event in one database transaction.

An identical user/item/idempotency-key retry returns the existing reservation. Reusing the same key for another item is rejected. Unlimited stock (NULL quantity) is not decremented.

### Cancellation transaction

Cancellation is permitted only while the redemption is `points_reserved` or `approved`; it cannot cancel a redemption already being processed or fulfilled. It locks the redemption, reservation and account, writes one idempotent reversal credit, restores finite reserved stock, marks the reservation released and the redemption cancelled, and records an append-only event in one transaction. Refunds are allowed even if the account has subsequently become restricted or suspended. Repeated cancellation returns the already-cancelled state without a second refund or stock restoration.

## Public release remains disabled

The customer-facing redemption API and UI remain disabled. The service-only RPCs are not exposed to authenticated or anonymous roles. Customer endpoints are deliberately deferred until fulfilment dispatch, provider idempotency, completion/failure handling, cancellation cut-offs, expiry/recovery, support review and reconciliation are implemented and tested. This prevents customers from reserving points or inventory that cannot yet be fulfilled.

No Rewards redemption has been enabled. No live Supabase migration or Vercel deployment has been performed.
