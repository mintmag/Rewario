# Stage 9.5.60 — Full Supabase Migration Bootstrap Validation

## Why this stage exists
The connected REWARIO Supabase project is healthy but currently has no recorded migrations, public/private application tables, or deployed Edge Functions. The repository contains migrations 001–047, while the existing PostgreSQL workflows validate selected migrations against purpose-built fixtures. Those targeted tests do not prove that the entire repository migration chain can initialize a fresh Supabase database in order.

## Implementation
- Added `tests/sql/full_schema_bootstrap_smoke.sql`.
- Added `.github/workflows/full-supabase-bootstrap.yml`.
- CI installs a pinned Supabase CLI 3.5.0, validates `supabase/config.toml`, starts an isolated local Supabase stack on PostgreSQL 17 (matching the connected project’s major version), and applies the complete migration sequence with `supabase db reset --no-seed`.
- The smoke test asserts that all 47 migrations are recorded, critical role/currency/gift/payment/audit/redemption tables exist, NGN is seeded, and every public application table has Row Level Security enabled.
- The workflow stops the local stack even when a preceding step fails.

## Safety boundaries
- The workflow has no Supabase access token, project reference, database password, or production secret.
- The CLI uses its local stack by default; no `--remote` target is supplied.
- No connected Supabase project was mutated. No migration was applied to the live REWARIO project.
- No Edge Function was deployed and no payment, notification, or other provider was activated.

## Acceptance criteria
This stage is complete only when the new GitHub Actions workflow passes on the current branch. Any failure must be investigated at the specific migration or security assertion; do not bypass or weaken the smoke test merely to obtain a green run.
