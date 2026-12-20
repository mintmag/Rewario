# Stage 9.5.83 — Public default-privilege hardening implementation

## Scope

This stage implements the controlled hardening plan from Stage 9.5.82 in the repository. It changes only the migration chain and isolated CI verification. It does not connect to, migrate, configure or otherwise modify the hosted Supabase project.

## Migration 056

The migration:

- Revokes default table privileges in `public` from `anon`, `authenticated` and `service_role` for objects created by `postgres`.
- Revokes default sequence privileges for the same roles.
- Revokes default function privileges for the same roles.
- Revokes the owner-wide default function EXECUTE grant from `PUBLIC`, which is necessary because PostgreSQL's global default function grant is not removed by a schema-scoped revoke.
- Revokes direct execution of `public.set_gift_redemption_order_country()` from `PUBLIC`, API roles and `service_role`. The existing trigger remains installed and invokes the helper through PostgreSQL's trigger mechanism.

No `supabase_admin` default ACL is altered. Platform-managed defaults remain outside customer control. No schema CONNECT/TEMP or `public` schema USAGE privileges are revoked.

## Regression coverage

The existing `tests/sql/public_default_privileges_smoke.sql` probe is now wired into the clean local Supabase bootstrap workflow. It creates disposable probe objects as `postgres`, verifies effective default privileges, checks the redemption-country trigger helper's direct EXECUTE boundary, and proves the trigger still derives the country code when invoked by a table trigger.

The full migration bootstrap and production post-deploy smoke contract now expect 56 migrations.

## Required validation

- GitHub Actions must complete the full isolated Supabase bootstrap and the default-privilege probe successfully.
- Review any failure before merging; do not weaken the assertions to obtain a green run.
- Hosted Supabase Data API automatic-exposure settings and hosted object ownership still require a separate read-only verification.
- The production migration workflow remains manual and guarded. This stage does not dispatch it.

## Status boundary

A successful pull-request CI run validates the repository migration chain against a clean local Supabase stack only. It does not prove that the hosted Supabase project has been migrated or that its Data API settings have been changed. Both Rewario services remain disabled by default.
