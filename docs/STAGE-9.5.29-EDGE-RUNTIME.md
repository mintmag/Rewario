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

The shared CI workflow includes five new Edge runtime tests for standard headers, valid preflight, denied origins, unsupported methods and safe error handling.

## Not performed

- No existing Edge Function business handler was replaced or deployed.
- No Supabase migration was applied.
- No production configuration or secrets were changed.
- PR #1 remains draft and unmerged.
