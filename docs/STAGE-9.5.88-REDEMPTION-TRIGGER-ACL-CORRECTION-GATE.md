# Stage 9.5.88 — Redemption trigger ACL correction: implementation gate

## Finding

Migration 047 creates `public.set_gift_redemption_order_country()` as a `SECURITY DEFINER` trigger function with an empty `search_path`. It attaches that function to `public.gift_redemption_orders` through the `gift_redemption_order_country_snapshot` trigger.

Migration 047 explicitly revokes direct execution from `PUBLIC`, `anon`, and `authenticated` for the actor-aware fulfilment and release RPCs, and grants those RPCs to `service_role`. It does not explicitly revoke direct execution on the trigger function.

PostgreSQL grants `EXECUTE` on newly created functions to `PUBLIC` by default unless that default is changed. Therefore the trigger function may be directly callable by API roles through the Data API even though it is intended only to run as a trigger. This is a source-level ACL omission; it is not evidence that migration 047 has been applied to the connected Supabase project.

## Required forward-only correction

Do not edit migration 047. Create a new migration using the repository's pinned Supabase CLI workflow and include:

```sql
REVOKE ALL ON FUNCTION public.set_gift_redemption_order_country()
FROM PUBLIC, anon, authenticated, service_role;
```

Do not grant direct execution to any application role. PostgreSQL invokes a trigger function through its trigger binding; direct function EXECUTE is not required for normal trigger firing.

## Required regression coverage

Extend the migration-047 SQL smoke coverage and the full local Supabase bootstrap checks to prove all of the following after the corrective migration:

1. `has_function_privilege` reports no direct `EXECUTE` for `PUBLIC`, `anon`, `authenticated`, or `service_role` on the trigger function.
2. The trigger remains attached to `public.gift_redemption_orders` for `BEFORE INSERT OR UPDATE OF option_id, country_code`.
3. An authorised service-role insert snapshots the selected option's country code, ignoring a caller-supplied country.
4. An authorised update that attempts to change the country is reset to the option's country.
5. The migration does not alter the service-role-only boundary for reservation, fulfilment, or release RPCs.
6. The entire ordered migration chain succeeds from an empty local Supabase database.

The full bootstrap currently asserts 47 migrations. Update that expected count only in the same change that adds the new migration.

## Validation and release gate

- Generate the migration with `supabase migration new <descriptive-name>`; do not hand-invent a migration filename.
- Apply the entire migration chain to a disposable local Supabase stack with the repository's pinned CLI (3.5.0).
- Run the trigger ACL and trigger-behaviour regression checks, then the complete bootstrap smoke test.
- Review the resulting catalog ACLs and trigger metadata.
- Keep the PR draft and unmerged until the full chain and regression tests pass.
- Do not apply this migration to the connected Supabase project or deploy Edge Functions as part of this repository-only correction.

## Current environment limitation

The connected GitHub repository is available, but this execution environment has no Supabase CLI, Docker, or PostgreSQL client, and cannot run the required local migration-generation and full-chain validation. The corrective migration is therefore intentionally **not** fabricated or committed. The live Supabase project remains untouched. Resume by running the pinned CLI generation and local validation in the repository's CI-capable environment, then commit the migration, regression tests, bootstrap count update, and workflow wiring together.
