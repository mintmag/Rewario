# Stage 9.5.27 — Persistent Audit Infrastructure

## Implemented

- Added `createSupabaseAuditStore()` in `supabase/functions/_shared/audit-store.ts`.
- The adapter persists validated `AuditRecord` values through the restricted `public.append_audit_log` RPC from migration 022.
- Database-generated UUIDs are returned as the canonical persisted event IDs.
- Application category, action, actor type, actor role/scope, resource target, outcome, request/correlation IDs, description and occurrence timestamp are mapped to the exact SQL function parameters.
- Auth-user UUIDs are populated only for customer/admin/staff/super-admin actors whose identifiers pass UUID validation. Other actor identifiers are stored in `actor_reference`.
- Actor email is never persisted by this adapter.
- IP address and user-agent values are omitted. Request IDs are stored in their dedicated columns; only method and sanitized path are retained as optional metadata.
- Severity, schema version, safe changes and application metadata are retained in the metadata JSON object.
- Metadata keys rejected by the database safety function are recursively removed before the RPC call. This resolves the mismatch where TypeScript redaction retained sensitive key names but SQL rejects those names even when redacted.
- Database errors are converted to generic adapter errors.

## Security and integration boundary

Construct the adapter only inside a server-side Edge Function using a service-role Supabase client. Do not import it into browser code. Establish actor identity from verified authentication and server-side role/scope checks before creating the audit record. Do not trust actor IDs, IP addresses, or request context supplied in arbitrary request JSON.

The adapter does not call `createAuditRecord` itself: callers must create/validate the record using the shared audit contract after establishing trusted context. The returned database UUID is authoritative; the locally generated `AuditRecord.eventId` remains a pre-persistence correlation value and is not substituted for the database primary key.

## Files

- `supabase/functions/_shared/audit-store.ts`
- `supabase/functions/_shared/audit-store.test.ts`
- `.github/workflows/shared-tests.yml`

## Validation

The shared CI workflow passed at commit `4e879a77d5440b837c8af454824a915bf78b100b`: all shared modules passed `deno check`, and **17 tests passed, 0 failed** (7 shared contract tests + 5 persistent rate-limit/idempotency tests + 5 audit adapter tests). Run: https://github.com/mintmag/Rewario/actions/runs/50319809940.

## Not performed

- No audit migration was applied to the user's Supabase project.
- No Edge Function was wired to the adapter yet.
- No production deployment or live provider operation was performed.
- PR #1 remains draft and unmerged.
