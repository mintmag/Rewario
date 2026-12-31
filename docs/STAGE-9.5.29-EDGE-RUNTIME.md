# Stage 9.5.29 — Standard Edge Function Runtime

## Implemented

- Added `supabase/functions/_shared/edge-handler.ts`.
- Added `supabase/functions/_shared/edge-handler.test.ts`.
- The wrapper centralises:
  - CORS preflight handling using the existing explicit-origin policy.
  - Per-endpoint HTTP method allow-lists.
  - Request/correlation ID generation and response propagation.
  - Structured request-scoped logging.
  - Safe conversion of unhandled errors through the shared API error normalizer.
  - Consistent `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` headers.
- The wrapper deliberately does not perform authentication, authorization, rate limiting, idempotency, audit recording or business logic. Those controls must remain explicit in each endpoint.

## Security boundary

CORS is not authentication. Non-browser callers can still invoke endpoints, so every protected handler must verify the bearer token, resolve permissions, enforce ownership and business rules, and use privileged Supabase clients only after those checks.

The default method allow-list is POST. Each endpoint must declare its own methods. CORS allowed methods are aligned with the endpoint allow-list unless explicitly overridden.

## Validation

The shared CI workflow passed at commit `d20bea287c5c73e9e0545a2766f99b358ec8cd13`: all shared modules passed `deno check`, and **26 tests passed, 0 failed** (7 shared contract tests + 5 persistent storage tests + 5 audit-store tests + 4 audit-service tests + 5 Edge runtime tests). Run: https://github.com/mintmag/Rewario/actions/runs/50323106224.

The first CI attempt exposed an environment-permission assumption in the shared logger. Environment detection now safely falls back to `production` when the runtime does not grant environment-variable access; logging remains available in restricted test environments.

## Not performed

- No existing Edge Function business handler was replaced or deployed.
- No Supabase migration was applied.
- No production configuration or secrets were changed.
- PR #1 remains draft and unmerged.
