# Stage 9.5.239 — Permanent Rewario Rewards points and customer read APIs

## Permanent points policy

Migration 105 makes the Rewario Rewards non-decay promise enforceable in PostgreSQL:

- Reward ledger rows cannot carry an expiry timestamp.
- An `expiration` ledger entry is prohibited.
- Earning rules cannot set `points_expiry_days`.
- Campaigns cannot set `points_expiry_days`.
- The migration performs a preflight check and stops without changing existing data if any expiry configuration or expiration entries already exist. Such records require review before this policy can be applied.

The existing points posting function remains service-role-only. Its attempts to post expiry timestamps or expiration entries are rejected by the new constraints.

## Customer read experience

- Added JWT-authenticated, read-only Rewards overview and activity endpoints.
- Ownership is derived from verified Supabase Auth; persistent per-user rate limits are enforced.
- The account endpoint returns the user's point balance and lifetime earned/redeemed totals. A user with no reward account sees a zero-point, not-yet-started state without creating a database row.
- Activity is paginated and filtered by both reward account ID and verified user ID.
- API projections omit expiry fields, source identifiers, idempotency keys and private metadata. BIGINT points are returned as decimal strings.
- The Rewards page now shows balance, lifetime totals and activity while clearly separating points from naira and Rewario Credit.

## Redemption boundary

Points redemption remains disabled until catalogue eligibility, atomic point reservation, fulfilment, cancellation, reversal and support reconciliation are implemented and tested. This stage does not award points, redeem points or mutate balances.

## Database and release boundary

Migration 105, its SQL smoke test, the read endpoints, shared serializers, customer service and UI remain code-only. CI applies the full migration chain to an isolated local Supabase database; the connected hosted Supabase project is not changed.
