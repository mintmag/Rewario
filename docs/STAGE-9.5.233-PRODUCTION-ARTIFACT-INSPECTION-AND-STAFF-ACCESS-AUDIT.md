# Stage 9.5.233 — Private Production Artifact Inspection and Staff Access Audit

## Implemented
- Added a dedicated `view_physical_card_production_artifacts` permission. The fulfilment-manager role receives this read-only permission; Super Admin retains platform-wide authority.
- Added a staff-authenticated inspection Edge Function. It verifies the Rewario user session and permission before requesting metadata.
- Added a database-side permission recheck and append-only access event in the same transaction as the metadata projection.
- The projection deliberately omits the private Storage object path, converter attestation payload and PDF bytes. It does not create a signed URL or permit download.
- Direct table access to the access-event ledger is revoked and RLS is enabled. The RPC is executable only by the service role.
- Added Edge Function regression tests and a SQL smoke test.

## Security boundary
This stage enables audited metadata inspection only. It does not enable PDF download, printing, dispatch, supplier/printer access, or customer access. A future controlled file-release stage must separately define maker-checker approval, short-lived access, purpose binding, revocation and printer identity controls.

## Deployment and verification
Migration 102 and the inspection endpoint are committed as code only. No hosted migration or Edge Function deployment was performed. Deno and database smoke tests have not been executed in this environment.
