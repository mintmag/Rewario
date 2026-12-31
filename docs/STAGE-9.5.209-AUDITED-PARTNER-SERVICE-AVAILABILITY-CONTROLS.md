# Stage 9.5.209 — Audited partner service availability controls

## Administrative controls

- Added a restricted, reason-required pause/resume control for published partner service offers.
- Added disable/enable controls for partner API integrations.
- The partner governance workspace uses server-issued update timestamps and refreshes the directory after a confirmed action.
- Controls are exposed only to staff with the existing `manage_partner_services` permission at global scope. The database rechecks that permission; hiding a control in the browser is not an authorization boundary.

## Resume safeguards

- An offer can be resumed only from the paused state. It must have an active, verified provider and a current active agreement. If it depends on an integration, that integration must be active and its required credential must be configured in the approved secret store.
- An integration can be enabled only when its provider is active and verified, a current active agreement exists, and the required credential secret reference is configured (unless the integration explicitly uses no authentication).
- A pending-review offer cannot be resumed directly into publication. Offer review remains a separate gate.
- No secret values, webhook secrets, contact details, commercial terms or customer order records are returned to the browser.

## Transaction integrity and audit

- Migration 094 adds a private idempotency ledger and a SECURITY DEFINER RPC with an empty search path.
- The RPC locks the target row, checks the expected update timestamp, rechecks permission, applies the state change, and records both the central audit log and administrative activity log in the same transaction.
- Each request uses a UUID idempotency key and canonical payload hash. A stale concurrent edit is rejected rather than overwriting a newer state.
- Reasons are mandatory and bounded. Only the trusted Edge Function's service-role client can execute the RPC.

## Verification

- Added SQL smoke coverage for RLS, execution grants, SECURITY DEFINER, empty search path, permission checks, concurrency, idempotency and audit writes.
- Added Deno regression coverage for the browser controls and endpoint contract.
- Advanced the clean migration bootstrap expectation to 94 migrations.
- No provider was activated, no API credentials were added, and no external booking/ride/flight integration was enabled.
- No hosted Supabase migration, production deployment or PR merge was performed.
