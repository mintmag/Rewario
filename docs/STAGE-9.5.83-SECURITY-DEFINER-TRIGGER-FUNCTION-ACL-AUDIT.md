# Stage 9.5.83 — SECURITY DEFINER trigger-function ACL audit

**Status:** Source audit finding recorded; corrective CLI-generated migration and isolated bootstrap verification are pending. No live database changes have been made.

## Finding

Migration `047_gift_redemption_admin_permissions.sql` creates:

```sql
CREATE OR REPLACE FUNCTION public.set_gift_redemption_order_country()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
```

The same migration creates the trigger `gift_redemption_order_country_snapshot` and later revokes/grants execution privileges for the actor-aware fulfilment and release functions. It does not explicitly revoke execution on `public.set_gift_redemption_order_country()`.

PostgreSQL grants EXECUTE on newly created functions to `PUBLIC` by default unless that default has been revoked for the creating owner. Consequently, the migration source does not establish a least-privilege ACL for this SECURITY DEFINER trigger function. This is a source-level finding; the connected project's current database has no Rewario migration history or application tables, so there is no deployed Rewario instance of this function to report as exposed.

## Required correction in the next migration

After the default-privilege hardening migration is in place, explicitly harden the existing function:

```sql
REVOKE ALL ON FUNCTION public.set_gift_redemption_order_country()
FROM PUBLIC, anon, authenticated, service_role;
```

The trigger must continue to work for authorised table writes. Verify trigger invocation under the actual migration/table-owner and trusted service workflow in the isolated local database before rollout. Do not grant direct API execution merely to make a trigger work; trigger invocation and direct RPC execution are distinct paths.

If an authorised backend workflow genuinely requires direct invocation, add a narrowly scoped explicit grant only after proving that requirement and testing it. Do not expose this helper as a customer RPC.

## Regression gate

Add an assertion to the post-hardening SQL test that checks the effective ACL for this exact function and fails if grantee OID 0 (PUBLIC), `anon`, `authenticated` or `service_role` retains EXECUTE. The test must run after migration 048 (or the actual CLI-generated next migration number), and the migration-chain count must be derived from the final ordered chain rather than assumed.

Also verify:
- The trigger still snapshots country from the selected redemption option.
- A client cannot directly call the SECURITY DEFINER trigger function through an exposed RPC.
- An authorised order insert/update still fires the trigger.
- Existing actor-aware fulfilment and release functions remain service-role-only.
- The complete clean migration chain passes, including all existing positive and negative RLS/security tests.

## Extended source review: migrations 001–024

A source-level review of the earlier migration range found SECURITY DEFINER functions in migrations 002, 003, 005, 007, 008, 013 and 017. The function definitions identified in those files have corresponding explicit function-privilege revocation statements in their migration source. Migrations 001, 004, 006, 009–012, 014–016 and 018–024 did not surface additional SECURITY DEFINER function definitions in this pass.

This is a static source review, not proof of the effective ACL after the entire chain runs. It does not replace the planned PostgreSQL catalog assertions and local migration-chain execution. In particular, it does not change the Stage 9.5.83 finding in migration 047.

## Scope and limitations

This finding does not prove current data exposure or successful exploitation. It identifies an ACL omission in the repository's migration source that should be corrected before Rewario application migrations are deployed. No migration file was edited in place, no live SQL was executed, and no hosted Supabase settings were changed.

## Extended source review: migrations 025–046

A second static pass reviewed the SQL function definitions and their explicit privilege statements across migrations 025–046. It found SECURITY DEFINER routines in migrations 025–027, 029–030, 033–034, 036–040, 042 and 044–046. The definitions were checked against function-specific revocations in the creating migration or, where a later migration used `CREATE OR REPLACE FUNCTION`, against the earlier ACL hardening for that same function identity.

No additional confirmed missing function-execution revocation was identified in migrations 025–046. The review deliberately did not classify every same-file absence as a defect: for example, a function redefinition can retain the ACL established by its earlier creation, and ordinary SECURITY INVOKER helpers do not require the SECURITY DEFINER treatment described in this audit. The trigger helper introduced in migration 047 is different: it is a newly created SECURITY DEFINER trigger function, and the reviewed migration chain contains no earlier ACL revocation for that function identity.

This conclusion is limited to source-level function ACL statements in the reviewed migration files. It does not establish the effective runtime ACL after the full chain, default privileges, role membership, grants made outside migrations, or hosted platform behaviour. Those require the planned isolated migration-chain run and PostgreSQL catalog assertions.

## Audit method and verification state

- Reviewed the function definitions and function-specific `REVOKE ALL ON FUNCTION` / `GRANT EXECUTE ON FUNCTION` statements in migrations 025–046.
- Cross-checked redefined function identities against earlier migrations rather than treating each migration as an isolated ACL state.
- Kept the migration 047 trigger-function omission as the only confirmed source-level gap found in this pass.
- No SQL was run against the hosted database, no migration was created or applied, and no CI result is claimed for this expanded static review.

## Administrative redemption actor-provenance review

A follow-up review traced the actor ID passed to migration 047's actor-aware fulfilment and release functions through the administrative Edge Function:

- `admin-gift-redemption-orders` first requires an authenticated Supabase user.
- It checks `manage_gift_redemptions` permission for the `country:NG` scope before allowing list or state-changing actions.
- The RPC arguments `p_actor_user_id` are populated from the verified `user.id` returned by authentication; the request parser does not accept an actor ID.
- The parser uses an allow-list of request keys and has a regression test proving that a client-supplied `actor_user_id` is rejected.
- The administrative handler rate-limits by authenticated user and request IP before performing the action.
- The SQL functions are granted to `service_role` rather than directly to customer roles; the Edge Function is the intended authorization boundary for this workflow.

This source trace supports the intended actor-provenance path, but it is not a runtime authorization test. The full local bootstrap should additionally exercise: unauthenticated denial, authenticated user without the permission denied, authorised Nigeria-scope administrator success, and rejection of any attempt to spoof the actor identity. The current handler is explicitly Nigeria-scoped; adding another country must use a verified country scope rather than trusting a client-supplied country.

No application code or migration was changed in this follow-up review. No live database or deployed Edge Function was modified.


## Follow-up: shared administrative permission regression coverage

The shared Edge Function permission resolver now has a dedicated Deno regression suite at `supabase/functions/_shared/permissions.test.ts`. The suite exercises the resolver and its enforcement helpers with a deterministic in-memory Supabase query mock.

Coverage added:
- A `fulfilment_manager` role with `manage_gift_redemptions` is effective only in the exact assigned country scope.
- A Nigeria assignment does not authorise Ghana or a state scope.
- A global `super_admin` assignment is recognised as platform-wide authority.
- Non-expiring delegated permissions remain active; expired delegated permissions do not authorise.
- `requirePermission`, `requireRole`, and `requireAnyPermission` reject a user lacking the requested authority.
- `canAccessScope` requires a matching role or global Super Admin.
- Invalid global-scope identifiers are rejected.

The test suite is included in `.github/workflows/shared-tests.yml`. These are unit-level authorization-logic tests using mocked query results. They do not prove live database grants, RLS policy behaviour, role-assignment write controls, Supabase Auth verification, or the complete Edge Function request path. Those require isolated database and Edge Function integration tests after the migration chain is available locally.

The current migration design also constrains the Super Admin assignment to global scope and enforces at most one Super Admin row with a partial unique index in migration 003. Migration 047 adds `manage_gift_redemptions` to the Super Admin and fulfilment-manager role mappings; no user is assigned either role by that migration.
