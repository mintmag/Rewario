# Stage 9.5.82 — Public-schema default privilege hardening plan

**Status:** Corrected implementation plan; CLI-generated migration and project-setting verification remain pending. No database changes have been made.

## Why this stage exists

The connected REWARIO Supabase project was inspected read-only on 2026-12-19. The inspected `public` and `private` schemas contained no Rewario application tables, no Rewario migration history and no application policies. Supabase Security and Performance Advisor returned zero lints. Those results do not establish that future objects will be safe.

The catalog inspection found broad default ACLs for `anon` and `authenticated` under both `postgres` and `supabase_admin` in `public`. Default ACLs affect future objects created by the respective owner; they are not evidence that absent Rewario application tables currently contain exposed data.

## Important Supabase platform limitation

**Do not attempt to alter the `supabase_admin` default privileges.** Supabase documents that customers cannot change that internal role's defaults; PostgreSQL rejects the attempt with permission denied. Supabase uses this role for internal administration and platform operations. Those defaults are platform-managed, not a customer-controlled migration target.

Therefore, the hardening strategy is:

1. Make sure all Rewario-owned migrations and application objects are created by the controlled `postgres` migration owner, never by `supabase_admin`.
2. Revoke unnecessary future-object defaults for `postgres`.
3. Disable automatic exposure of newly created tables in the Supabase Data API settings where that setting is available for this project. Verify the actual setting rather than assuming it is disabled.
4. Explicitly review and grant only the table, sequence and function privileges each API role actually needs. Keep `service_role` server-side only.
5. Monitor object ownership and grants so unexpected objects owned by `supabase_admin` are identified and reviewed. Do not claim customer control over platform-owned defaults.

Supabase's current documentation explains both the default grants and the `supabase_admin` limitation:
- https://supabase.com/docs/guides/api/securing-your-api
- https://supabase.com/kb/troubleshooting/cant-change-the-default-privileges-of-supabase_admin-in-the-public-schema-448af9

## Required migration

Generate the migration with the installed Supabase CLI command `supabase migration new harden_public_default_privileges`. Do not invent a timestamp or apply SQL directly to the connected project.

For objects created by `postgres`, the migration should revoke automatic privileges from `anon`, `authenticated` and `service_role` in `public`, unless a documented Rewario workflow requires a narrower explicit grant:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;
```

PostgreSQL grants function EXECUTE to `PUBLIC` by default. A schema-scoped revoke does not remove a global default grant to `PUBLIC`. Add the owner-wide revoke:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
```

This owner-wide function change also affects functions created by `postgres` outside `public`. Any private helper function called by an RLS policy or trusted workflow must receive a deliberate, explicit EXECUTE grant to its required role. Test these dependencies before rollout.

Do not include any `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin` statement. Do not revoke database CONNECT/TEMP or `USAGE` on the `public` schema as a shortcut; those platform permissions can be required by Supabase services.

## Required verification gates

- Run `supabase --version` and discover the supported command with `supabase migration new --help`. The repository currently pins Supabase CLI 3.5.0; CLI v3 has breaking changes, so verify the exact syntax against that version.
- Generate the migration with the CLI; inspect its timestamp and SQL.
- Run the complete clean local bootstrap from migration 001 through the new migration. Update the bootstrap smoke test's expected migration count only after confirming the actual chain.
- Assert that `postgres` no longer grants default table, sequence or function privileges to `anon`, `authenticated` or `service_role` in `public`, and that its global default function EXECUTE grant to `PUBLIC` is removed.
- Do not write an assertion that expects `supabase_admin` defaults to be changed. Instead, record that those defaults remain platform-managed and verify Rewario application objects are not created under that owner.
- A standalone regression probe now exists at `tests/sql/public_default_privileges_smoke.sql`. It creates and drops disposable table, sequence and function objects as `postgres`, then checks effective privileges for `anon`, `authenticated`, `service_role` and `PUBLIC`.
- The same regression probe now requires the SECURITY DEFINER trigger helper introduced in migration 047 (`public.set_gift_redemption_order_country()`) to have no direct EXECUTE grant for API roles or `service_role`. The source-level omission and required correction are documented in Stage 9.5.83.
- Wire that probe into `.github/workflows/full-supabase-bootstrap.yml` in the same commit that adds the CLI-generated hardening migration. Do not run it before the migration, because the current baseline is expected to fail these assertions.
- In the isolated database, also verify that explicit least-privilege grants work and RLS independently denies unauthorised rows.
- Verify that explicit least-privilege grants work and RLS independently denies unauthorised rows.
- Verify the live Data API automatic-exposure setting separately; do not assume a local config file changes the hosted project setting.
- Run Supabase Security and Performance Advisors and review object grants, policies, functions, views and Storage policies.
- Only after all local tests pass, prepare a separately reviewed deployment plan. This document does not authorise or perform a live migration.

## Current boundary

No live Supabase schema, data, grants, policies, secrets, functions or settings were changed. The local CLI and repository checkout are not available in this execution environment, so the CLI-generated migration and clean-stack execution remain pending. The existing full-bootstrap GitHub Actions workflow uses Supabase CLI 3.5.0 and is the project's validation path once the migration is committed.

**Security rule:** Rewario must never collect or store payment-card numbers, CVV/CVC or ATM PINs. Payment entry remains on provider-hosted/tokenised payment pages; Rewario stores only the minimum verified transaction metadata required for reconciliation.
