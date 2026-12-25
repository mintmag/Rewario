# Stage 9.5.235 — Transactional pre-print eligibility gate

## Implemented

- Added the staff-authenticated `run-physical-card-preprint-gate` Edge Function and dedicated permission.
- Added migration 104 with a service-role-only, SECURITY DEFINER RPC. It locks and rechecks the production artifact, integrity record, print job, paid order, exact latest revision, sender approval, independent internal approval, active production-ready specification, selected print option and its pause/availability window.
- The artifact is eligible only when its registered PDF digest still equals both the last expected and observed digest and the integrity state is `verified`. A quarantined or stale artifact cannot pass.
- Successful checks create an append-only, RLS-protected audit event. No storage path, signed URL, PDF bytes or converter attestation is returned.
- The persisted result explicitly fixes `dispatch_authorized = false`. The endpoint creates no printer queue and does not transfer the PDF.

## Explicit production boundary

A passed pre-print gate is an eligibility snapshot, not a print release. Actual printer dispatch remains disabled until a real printer provider, authenticated transfer protocol, idempotent dispatch/reconciliation contract, printer acknowledgement handling and operational audit are implemented and tested. No print provider has been selected or activated here.

The stock check uses the current catalogue controls: active option, not temporarily paused, within its configured availability window and linked to the approved active specification. It does not claim a physical inventory quantity check where no stock-quantity ledger exists.

## Validation

- Deno regression and SQL smoke tests added.
- The migration is code-only and must be applied through the controlled migration pipeline. Hosted Supabase has not been changed.
- This environment cannot run Deno or psql directly; GitHub Actions is the authoritative validation path.
