# Stage 9.5.185 — Supplier purchase-order acknowledgement

## Delivered
- Added a service-role-only atomic database function for supplier acknowledgement of its own submitted procurement order.
- The database independently verifies active supplier membership, owner/manager role, supplier activation, verification and signed agreement.
- Uses an idempotency UUID and canonical payload hash. Replays return the original result; conflicting reuse is rejected.
- Uses the order's expected `updated_at` value to reject stale submissions.
- Acknowledges the ordered quantities and records an optional supplier reference and expected delivery date.
- Appends an immutable `supplier_activity_events` entry in the same transaction.
- Added an authenticated, rate-limited Edge Function and supplier portal action.
- Supplier receipt confirmation remains Rewario-controlled; acknowledgement does not confirm shipment, goods receipt, inventory acceptance or supplier payment.

## Security and release boundary
- The idempotency table has RLS enabled and no direct client or service-role mutation grants.
- The RPC has an empty search path and is executable only by `service_role`.
- The Edge Function requires a verified user JWT and uses the authenticated user's ID as the actor.
- No supplier credential, service-role key or provider secret is exposed in the browser.
- Migration 079 is part of the local CI bootstrap only. It has not been applied to the hosted Supabase project.
- No deployment, live supplier notification or external provider activation is included.

## Verification
- Shared infrastructure CI includes the endpoint type check and supplier portal regression test.
- Full migration bootstrap includes the migration-count and SQL privilege smoke checks.
