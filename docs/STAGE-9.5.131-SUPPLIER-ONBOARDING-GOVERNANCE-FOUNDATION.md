# Stage 9.5.131 — Supplier onboarding governance foundation

## Delivered on the Rewario architecture branch

- Added migration 069 with private supplier verification cases, idempotent onboarding request records and append-only supplier activity events.
- Added dedicated `manage_suppliers` and `review_suppliers` permissions, initially assigned to Super Admin only.
- Added `create_supplier_onboarding_atomic(...)`, a service-role-only database transaction with a fixed empty search path. It creates a pending supplier and an opened verification case together, returns the original records for a safe same-payload retry, and records central administrative and supplier activity events.
- Supplier commercial tables are read-only to the server service role; browser roles cannot read or mutate the new private governance tables. Future supplier writes must use tenant-checked, audited RPCs.
- Added authenticated `admin-supplier-governance` and `admin-supplier-onboarding` Edge Functions with server-side permissions, persistent rate limits, strict input allow-lists, HTTPS validation, payload hashing and idempotency.
- Added the restricted `/admin/suppliers/` workspace for supplier register search/filter and pending supplier onboarding.
- Supplier records remain distinct from retail merchants. Supplier identity, procurement terms and sourcing relationships are not exposed through customer marketplace responses.
- New suppliers remain pending, unverified, uncontracted and inactive. This stage does not approve evidence, verify suppliers, sign agreements, activate supplier accounts, approve product offers or publish products.

## Verification

- Added SQL smoke coverage for RLS, client privilege revocation, service-role write restrictions, fixed-search-path RPC privileges, idempotent supplier/case creation, initial pending states and immutable supplier activity events.
- The migration chain currently contains 69 migrations. The clean Supabase bootstrap and related CI checks are being rerun after correcting an accidentally duplicated SQL fragment at the end of migration 069.
- Do not treat this stage as CI-verified until the latest clean bootstrap and supplier smoke test report success.

## Release boundary

All changes are confined to `feature/rewario-architecture-continuation` and PR #15. No production Supabase migration, supplier record, Storage bucket, Edge Function deployment, provider activation or Vercel deployment was performed.
