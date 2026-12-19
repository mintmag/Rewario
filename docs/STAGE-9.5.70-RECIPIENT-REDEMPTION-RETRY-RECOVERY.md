# Stage 9.5.70 — Recipient Redemption Retry Recovery

## Finding
A recipient redemption-order request can be rejected when the server determines that an idempotency key was previously bound to a different request payload. The browser error handler attempted to clear an undeclared variable, which would itself raise a `ReferenceError` and prevent recovery.

## Change
- On this specific server conflict, clear the persisted and in-memory idempotency record for the current gift using the existing `clearOrderIdempotencyKey` helper.
- The next submit recalculates the request fingerprint and obtains a fresh idempotency key.
- Identical retries after transient failures continue to reuse their key; normal successful reservations continue to clear their key.

## Validation
- The shared infrastructure workflow already syntax-checks all browser JavaScript and runs `js/gift-redemption-contract.test.js`.
- The change is isolated to the recipient browser retry-recovery branch; server-side reservation idempotency and ledger controls remain authoritative.
- CI for this commit must complete before this stage is considered validated.

## Production boundary
No live Supabase migrations, Edge Function deployment, payment-provider activation, production secrets, customer contact, or production deployment were performed.
