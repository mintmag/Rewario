# Stage 9.5.81 — Connected Supabase Security Baseline Audit

**Project:** REWARIO (`ujlsnfmraoawtjtgbshl`)  
**Audit mode:** Read-only inspection through the connected Supabase tools  
**Date:** 2026-12-19  
**Status:** Initial baseline captured; application schema not deployed  
**Scope:** Rewario only

## 1. Executive result

The connected Supabase project currently has no Rewario application migrations recorded and no application tables in the inspected `public` or `private` schemas. This means there is not yet a deployed Rewario database schema to certify or penetration-test.

The platform-managed Supabase schemas (including Auth, Storage and Vault) are present. They must not be mistaken for deployed Rewario application tables.

The Security Advisor and Performance Advisor returned zero lints during this inspection. This is not evidence that Rewario is secure: the application schema is absent, so most application-specific checks have no objects to inspect.

**Important finding requiring a tracked migration before application schema rollout:** the connected database's `public` default privileges currently grant `anon` and `authenticated` broad privileges on future tables, sequences and function execution for objects created under both the `postgres` and `supabase_admin` owners. A follow-up catalog query on 2026-12-19 confirmed the same default ACL categories for `service_role` as well. The exact catalog ACLs observed included:
- Tables: broad privileges for `anon`, `authenticated` and `service_role`, including `MAINTAIN` on PostgreSQL 17.
- Sequences: `SELECT`, `UPDATE` and `USAGE` for `anon`, `authenticated` and `service_role`.
- Functions: `EXECUTE` for `anon`, `authenticated` and `service_role`.

These are default ACLs, not proof that an existing Rewario table is exposed. No Rewario application tables were present. However, they create an unsafe default for future objects unless every migration explicitly revokes and grants the correct privileges. RLS does not remove SQL grants. The `postgres`-owned defaults can be hardened through a version-controlled migration. Supabase documents that customers cannot alter the platform-managed defaults for the internal `supabase_admin` role; do not attempt to revoke those defaults. Rewario application objects must be created by the controlled migration owner, and the Data API automatic-exposure setting must be checked separately before application schema rollout.

## 2. Read-only evidence

| Check | Observed result |
|---|---|
| Supabase project | REWARIO, `ujlsnfmraoawtjtgbshl` |
| Recorded database migrations | 0 |
| Rewario tables in `public` / `private` | 0 |
| Policies in `public` / `private` | 0 |
| Security Advisor | 0 lints returned |
| Performance Advisor | 0 lints returned |
| Public default table privileges | Broad grants to `anon`, `authenticated` and `service_role` |
| Public default sequence privileges | Broad grants to `anon`, `authenticated` and `service_role` |
| Public default function privileges | EXECUTE granted to `anon`, `authenticated` and `service_role` |
| Supabase-managed Auth/Storage/Vault schemas | Present |

The database catalog inspection was read-only. No table, policy, function, grant, default privilege, secret, setting or migration was changed. No user or customer data was created.

## 3. Repository migration-chain review

The repository contains migrations 001–047, including:
- 001: restricted `private` schema and backend-only helper execution.
- 023: enables RLS on public application tables, revokes selected dangerous table privileges, and strengthens audit-table write boundaries.
- 024: repairs the private-schema access baseline and rechecks RLS coverage.
- 025 onward: ledger, payment, notification, reveal, redemption and administrative controls.

The chain's security migration 023 explicitly states that RLS enablement does not replace policy review. The chain must also explicitly address default privileges for every role that may create objects. The live project has not yet received this chain, so repository controls must not be represented as active protections in the connected database.

## 4. Required corrective sequence

1. Generate the next migration using the Supabase CLI in a CLI-enabled repository workspace. Do not hand-invent a timestamped migration filename.
2. For objects created by `postgres`, revoke automatic default table, sequence and function privileges from `anon`, `authenticated` and `service_role` in `public`. Also revoke the global default function EXECUTE privilege from `PUBLIC`; explicitly grant only the helper-function access required by reviewed workflows.
3. Do not attempt `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin`: Supabase documents that customers cannot change this internal role's defaults. Keep all Rewario-owned migrations and application objects under the controlled `postgres` migration owner, verify ownership, and monitor for unexpected platform-owned objects.
4. Verify the hosted Data API setting that controls automatic exposure of newly created tables; do not assume a local migration changes this project-level setting.
5. Audit every migration for explicit grants, revokes, RLS policies, function EXECUTE grants, SECURITY DEFINER search paths, and any use of public user metadata for authorization.
6. Add database tests asserting that future `postgres`-owned tables/sequences/functions are not automatically exposed to API roles, and that each application table has RLS plus intentional per-operation policies and grants.
7. Run the full 001–047 migration chain on a clean isolated local Supabase stack, then add the new migration and rerun the complete bootstrap and SQL tests.
8. Run Security Advisor, inspect all findings, and perform positive/negative RLS and API authorization tests.
9. Only after successful local validation should the complete migration chain be considered for the connected project. Apply it as a controlled, reviewed deployment—not as an isolated feature migration against an empty database.

## 5. Why no live change was made

The connected project has no Rewario migration history. Applying only the digital-envelope catalogue migration would fail or create an incomplete schema because it depends on the Rewario foundation and existing application objects.

Applying all 47 migrations directly to the connected project before verifying the complete clean-stack bootstrap, security tests and migration-chain compatibility would be an avoidable risk. The explicit approval to work with Supabase is being used to inspect the project and prepare controlled changes, not to bypass the release sequence.

The current environment does not provide a local Supabase CLI or a checked-out repository workspace. The existing GitHub CI workflow does provide a pinned CLI and a clean local-stack bootstrap. A CLI-enabled workspace is required to generate the next migration correctly and validate the full chain before any database rollout.

## 6. Security references

- Supabase Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase Securing Your Data: https://supabase.com/docs/guides/database/secure-data
- Supabase Securing the Data API: https://supabase.com/docs/guides/api/securing-your-api
- Supabase Production Security Checklist: https://supabase.com/docs/guides/security/production-checklist
- Supabase limitation on changing `supabase_admin` defaults: https://supabase.com/kb/troubleshooting/cant-change-the-default-privileges-of-supabase_admin-in-the-public-schema-448af9
- Supabase Advisors: https://supabase.com/docs/guides/observability/advisors

Supabase documents that grants and RLS are separate checks; RLS policies do not revoke existing grants. New tables, sequences and functions need explicit least-privilege grants, and database tests must assert both allowed and denied operations.

## 7. Release status

- No production migration applied.
- No Edge Function deployed.
- No payment provider activated.
- No production secret changed.
- No customer data imported.
- No security certification or penetration-test claim made.

**Gate:** The next implementation task is the version-controlled default-privilege hardening migration, followed by the digital-envelope catalogue migration in the approved Stage 9.5.79 sequence. Both must pass the clean-stack migration and SQL security tests before rollout.
