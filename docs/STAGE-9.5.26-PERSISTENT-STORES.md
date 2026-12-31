# Stage 9.5.26 — Persistent Rate Limiting and Idempotency

## Implemented

### Persistent rate limiting
- Added `private.rate_limit_buckets` for shared fixed-window counters.
- Added `public.rewario_consume_rate_limit`, which uses an atomic PostgreSQL UPSERT and the database clock.
- Added `createSupabaseRateLimitStore()` in `supabase/functions/_shared/persistent-stores.ts`.
- Raw user IDs and IP identifiers are not written to the rate-limit table; the shared rate-limit module hashes the namespace and identifier before storage.
- The Edge Function adapter ignores the caller clock for authoritative bucket calculations; PostgreSQL determines the window and reset time.

### Persistent idempotency
- Added `private.idempotency_records`.
- Added restricted RPCs to atomically claim, complete, and fail an operation.
- Every claim uses a cryptographically random ownership token and a five-minute database lease.
- A stale processing claim can only be reclaimed after its lease expires; the new owner receives a new token.
- Completion and failure require the current token, request fingerprint, and processing state. A stale worker cannot overwrite a newer owner's result.
- Completed records are not silently reclaimed. Repeated matching requests receive the stored result; reuse with a different request fingerprint is rejected by the shared TypeScript layer.
- Replay response storage is limited to 64 KiB. Callers must only persist safe response bodies; never include gift PINs/secrets, authentication tokens, payment credentials, or private media URLs.

### Security boundaries
- Internal tables are in the restricted `private` schema and direct table privileges are revoked.
- RPC execution is granted only to `service_role`; anonymous and authenticated roles are explicitly denied.
- RPC functions are `SECURITY DEFINER` with an empty search path and fully qualified table references.
- Database failures are translated to generic adapter errors; internal SQL details are not passed to callers.

## Files added or changed

- `supabase/migrations/029_atomic_rate_limit_and_idempotency.sql`
- `supabase/functions/_shared/persistent-stores.ts`
- `supabase/functions/_shared/idempotency.ts`
- `supabase/functions/_shared/persistent-stores.test.ts`
- `tests/sql/029_storage_smoke.sql`
- `.github/workflows/shared-tests.yml`
- `.github/workflows/database-storage-tests.yml`

## Validation

The shared-module CI run completed successfully:
- All shared modules passed `deno check`.
- Existing shared regression tests: 7 passed.
- Persistent adapter tests: 5 passed.
- Total: **12 passed, 0 failed**.

A separate PostgreSQL 16 CI workflow applied migration 029 to a clean database and exercised rate-limit consumption, claim ownership, completion, and replay. The workflow passed: [run 50317348828](https://github.com/mintmag/Rewario/actions/runs/50317348828).

## Integration requirement

Edge Functions must construct these adapters with a server-side service-role Supabase client only:

- `createSupabaseRateLimitStore(serviceClient)`
- `createSupabaseIdempotencyStore(serviceClient)`

Never create a service-role client in browser JavaScript. For authenticated operations, derive the idempotency user ID from verified authentication, not request JSON. For guest operations, use a server-issued guest identity. Financial provider calls must also pass a stable provider-side idempotency key so a timeout/recovery cannot create a duplicate external charge.

## Not performed

- Migration 029 has not been applied to the user's Supabase project.
- No live payment, SMS, WhatsApp, email, voice, or media provider was called.
- No production deployment was made.
- The existing PR remains draft and unmerged.
