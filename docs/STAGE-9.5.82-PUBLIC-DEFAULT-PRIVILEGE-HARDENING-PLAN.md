# Stage 9.5.82 — Public-schema default privilege hardening plan

**Status:** Prepared for CLI-generated migration; not yet applied or represented as a completed migration.

## Why this stage exists

The connected REWARIO Supabase project was inspected read-only on 2026-12-19. The inspected `public` and `private` schemas contained no Rewario application tables, no Rewario migration history and no application policies. Supabase Security and Performance Advisor returned zero lints. Those results do not establish that future objects will be safe.

The catalog inspection found broad default ACLs for `anon` and `authenticated` under both `postgres` and `supabase_admin` in the `public` schema:

- Tables: broad read/write/DDL-related privileges.
- Sequences: read/write/usage privileges.
- Functions: execute privileges.

Default privileges affect objects created in the future by the named owner. They are not evidence that an absent Rewario application table currently contains exposed data. Existing-object grants and policies must still be audited separately.

## Required implementation

Generate the migration using the installed Supabase CLI command `supabase migration new harden_public_default_privileges`. Do not invent a timestamp or apply SQL directly to the connected project.

The migration must explicitly remove default access for both object-creating roles:

1. For `postgres` and `supabase_admin`, in schema `public`, revoke all default table privileges from `PUBLIC`, `anon` and `authenticated`.
2. Revoke all default sequence privileges from the same grantees.
3. Revoke default function EXECUTE from `PUBLIC`, `anon` and `authenticated`.
4. Do not grant blanket replacement access. Each future table, sequence or function must receive narrowly scoped grants only after its owner, API exposure, RLS policy and server-side call path are reviewed.
5. Keep `service_role` out of broad default grants as well; grant only the capabilities required by the trusted backend.
6. Add migration-time assertions that inspect `pg_default_acl` for both owners and fail if any of the prohibited grantees retain table, sequence or function access in `public`.
7. Do not modify existing object ACLs indiscriminately in this migration. Existing objects need a separately reviewed inventory and least-privilege plan.

Illustrative SQL pattern to adapt and verify in the generated migration:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
```

These statements are a reviewed implementation pattern, not a claim that the migration has been created or executed. PostgreSQL default ACL semantics are owner-specific; a revoke for one owner does not change another owner's defaults.

## Required verification gates

- Run `supabase --version` and discover the supported migration command with `supabase migration new --help`.
- Generate the migration with the CLI; inspect the generated timestamp and SQL.
- Run the complete clean local bootstrap from migration 001 through the new migration. Update the bootstrap smoke test's expected migration count only after confirming the actual chain.
- Assert no prohibited default ACL remains for either owner in `public`.
- Create disposable test objects as each owner in an isolated test database and verify that `anon` and `authenticated` cannot read/write tables, use sequences or execute functions unless an explicit grant is added.
- Verify that an explicit least-privilege grant works as intended and that RLS independently denies unauthorised row access.
- Run Supabase Security and Performance Advisors and review the full object grants, policies, functions, views and Storage policies.
- Only after all local tests pass, prepare a separately reviewed deployment plan. This document does not authorise or perform a live migration.

## Current boundary

No live Supabase schema, data, grants, policies, secrets, functions or settings were changed for this stage. The local CLI and repository checkout are not available in the current execution environment, so the CLI-generated migration and clean-stack execution remain pending. The existing full-bootstrap GitHub Actions workflow is the project's validation path once the migration is committed.

**Security rule:** Rewario must never collect or store payment-card numbers, CVV/CVC or ATM PINs. Payment entry remains on provider-hosted/tokenised payment pages; Rewario stores only the minimum verified transaction metadata required for reconciliation.
