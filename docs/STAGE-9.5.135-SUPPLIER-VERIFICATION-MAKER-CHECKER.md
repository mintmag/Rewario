# Stage 9.5.135 — Supplier verification maker-checker decisions

## Implemented in the feature branch

- Added migration `071_supplier_verification_maker_checker.sql` with a private proposal table, idempotency key/payload hash, one pending proposal per verification case, outcome/reason allow-lists and reviewer identity/timestamps.
- Added separate `propose_supplier_verification_decisions` and `approve_supplier_verification_decisions` permissions. Super Admin has both initially; the permission system supports separate delegated makers and checkers.
- Added an atomic proposal RPC. A case must be under review; all submitted evidence must have been reviewed; a verification recommendation requires at least one accepted evidence item.
- Added an atomic checker RPC. The proposal maker and original case opener cannot approve. The checker may approve or return a proposal; return leaves supplier state unchanged.
- Checker approval records the final verification decision and supplier activity/audit events. It deliberately leaves supplier account status pending and agreement status not_signed. Agreement execution and supplier activation are not triggered.
- Added authenticated, rate-limited `admin-supplier-verification-decisions` Edge Function with permission checks, bounded JSON requests, idempotency and no-store reads.
- Added a maker-checker panel to `/admin/suppliers/` for proposal submission, proposal history, independent approval and return.
- Added SQL smoke coverage for RLS, grants, SECURITY DEFINER/empty search_path, idempotency, maker self-approval prevention, accepted-evidence prerequisites, audit and activation separation.
- Registered the Edge Function, migration and smoke test in Supabase config and CI. The clean bootstrap now expects 71 migrations.

## Verification status

The new CI runs are queued:
- Shared infrastructure/type/syntax workflow: run `50750682744`.
- Full clean Supabase migration bootstrap and supplier decision smoke test: run `50750682719`.

This stage is not marked CI-verified until both workflows complete successfully. No production migration, live supplier decision, production deployment or supplier activation has occurred.

## Remaining supplier work

1. Supplier agreement issuance, signed-copy verification, expiry and termination.
2. Separate supplier activation and access gates.
3. Supplier team invitations and tenant-scoped portal.
4. Supplier offer submissions, quotation, procurement approval and purchase order controls.
5. Rewario product mapping, catalogue import, review and inventory synchronisation.
