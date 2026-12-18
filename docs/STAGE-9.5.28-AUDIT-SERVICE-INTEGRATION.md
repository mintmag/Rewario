# Stage 9.5.28 — Audit Service Integration

## Implemented

- Added `supabase/functions/_shared/audit-service.ts` as the single application-facing entry point for persistent audit writes.
- The service accepts the existing `AuditEventInput` contract, creates a validated/sanitized `AuditRecord`, and persists it through `createSupabaseAuditStore()`.
- It returns the canonical database-generated event UUID separately from the local event UUID used to correlate the attempted append.
- Validation failures stop before any database call.
- Database persistence failures propagate as sanitized errors. The service does not silently swallow failures or claim an event was recorded when PostgreSQL did not confirm it.
- Added service-level regression tests for successful persistence, invalid event rejection, sanitized database failures and caller-supplied validation limits.
- Shared CI now runs the service tests together with the existing audit adapter and infrastructure suites.

## Integration contract

Edge Functions should construct the event only after deriving actor identity from verified authentication and authorization results. The service must be instantiated with a trusted server-side Supabase client. Never pass actor identity, role, scope, IP address or request context directly from arbitrary client JSON.

This service does not make a business mutation and an audit append atomic. For financial, permission, identity and other high-risk workflows, the future Edge Function/database transaction design must ensure the business action cannot be falsely reported as audited. Do not blindly retry a completed business mutation solely because a separate audit append failed; use a durable outbox or a database transaction that records both together where atomicity is required.

## Current boundary

- The service is ready for Edge Function integration, but the existing `admin-actions` and `create-gift` Edge Function entry points are still placeholders. No fake business handlers were introduced.
- No production migration was applied, and no Edge Function was deployed.
- PR #1 remains draft and unmerged.

## Validation

The shared CI workflow passed at commit `f69ca3f8fe64dd49ff62d5775701b97116b1173a`: all shared modules passed `deno check`, and **21 tests passed, 0 failed** (7 shared contract tests + 5 persistent rate-limit/idempotency tests + 5 audit adapter tests + 4 audit service tests). Run: https://github.com/mintmag/Rewario/actions/runs/50321005006.
