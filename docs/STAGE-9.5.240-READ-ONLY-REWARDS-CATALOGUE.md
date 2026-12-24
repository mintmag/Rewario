# Stage 9.5.240 — Read-only Rewario Rewards catalogue

## Reuse of the existing catalogue

The Rewards catalogue schema already exists in migration 017. This stage does not recreate it or add a duplicate catalogue table. It adds a JWT-authenticated customer read endpoint and a safe catalogue projection.

## Customer catalogue endpoint

- Requires a verified Supabase Auth user.
- Uses a persistent per-user rate limit.
- Reads only published active catalogue items and limits the response to 100 entries.
- The selected projection deliberately excludes `item_configuration`, supplier/procurement identity, internal notes, monetary-value metadata, exact inventory quantity and private fulfilment fields.
- Only global and Nigeria catalogue items are included in the initial Nigeria launch projection.
- BIGINT points costs are serialized as decimal strings.
- The customer sees a points-balance and account-status eligibility preview, including stock, schedule, region and points shortfall checks.

## Important transaction boundary

This is a display and preliminary eligibility check only. It does not reserve inventory, enforce per-user redemption limits, debit points, create a redemption request, or claim that fulfilment is available. The response and UI explicitly keep redemption disabled. Final eligibility must be recalculated inside a future atomic database transaction that locks the reward account and catalogue inventory, enforces per-user limits, reserves points and stock, and records idempotent audit events.

## Deployment boundary

The endpoint, client service, UI and regression tests are code-only. Migration 106 removes direct client SELECT access to the catalogue table. The trusted service role retains the access needed by the authenticated read endpoint. This is required because row-level security alone does not hide private columns from a client that has table-wide SELECT grants. No hosted Supabase function or Vercel deployment is performed by this stage.
