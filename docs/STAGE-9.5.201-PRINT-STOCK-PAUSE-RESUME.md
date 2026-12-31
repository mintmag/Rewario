# Stage 9.5.201 — Audited temporary print-stock availability

## Administrator control

- Added an independent temporary-unavailability flag to physical print options.
- Authorised physical-card catalogue administrators can pause or resume a print option without deleting its specification, finish, availability dates, or pricing configuration.
- Pause and resume require a reason of at least 20 characters and are written to the existing append-only catalogue administration audit log.
- Existing customer-publication state remains independent: pausing stock does not unpublish the option or change its publication setting.
- The admin workspace clearly labels paused options and offers a resume action.

## Customer and order safety

- The customer-facing physical-card catalogue excludes temporarily unavailable print options.
- Existing print-option visibility, NGN, active specification, verified production readiness and date-window checks remain in force.
- Resuming availability does not automatically publish a hidden option or bypass production-readiness checks.
- Supplier identities and internal procurement information remain private.
- Existing paid orders and historical records are not rewritten by a pause.

## Verification

- Migration 093 adds the availability state with a default of available and an index for customer catalogue filtering.
- SQL smoke verifies the column, default, audited action codes and atomic RPC implementation.
- Deno regression checks administrator API, customer filtering and admin UI pause/resume controls.
- Full bootstrap migration count is now 93.

## Release boundary

No hosted Supabase migration, production deployment, supplier activation, payment, print production or PR merge was performed by this database feature. The website preview deployment is a separate frontend-only release and does not apply migration 093 to the hosted database.
