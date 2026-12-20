# Stage 9.5.108 — Independent Service Launch Configuration Contract

## Purpose

Define the backend-authoritative configuration and administrative control contract for independently launching Digital Gift Cards and Rewario Surprises. This is the technical design input for the next database and Edge Function implementation.

This document does not apply a migration, change a live setting, enable either service or claim that a launch-control interface exists.

## 1. Services and states

The service catalogue is fixed to these stable service codes:

- digital_gift_cards
- rewar​io_surprises

Each service has exactly one current state:

- disabled — no new customer transaction may begin; public information may remain available if approved.
- coming_soon — public informational presentation only; no transaction may begin.
- enabled — new transactions may begin, subject to all other eligibility, payment, inventory and operational checks.
- paused — stop new transactions while continuing safe servicing of existing paid gifts/orders, support, tracking, reconciliation, refunds and reversals.

The state is not a substitute for provider health, merchant eligibility, supplier availability, geography, inventory, fraud controls or regulatory approval. An enabled service can still reject a transaction for any of those independent reasons.

## 2. Authoritative storage model

The implementation should use a private-schema configuration table, not a client-writable public table.

One row per service:
- service_code (primary key, fixed allow-list)
- launch_state (fixed allow-list)
- public_message (optional, length-limited and reviewed)
- effective_at
- version (monotonically increasing)
- updated_at
- updated_by (auth user UUID)
- internal_reason (required for every state change; never included in public projection)

The migration should seed both services as disabled. A migration must never silently enable a service in production.

A separate append-only service-state event table should preserve:
- event UUID;
- service code;
- previous state and new state;
- actor user UUID and role snapshot;
- reason;
- configuration version;
- event timestamp;
- request/correlation identifier where available.

The event table must reject UPDATE and DELETE. Current state and event history must be writable only through a restricted backend operation. No anon or authenticated client receives direct table privileges.

## 3. Permission contract

Use the existing role and permission catalogues in public.app_roles, public.permissions, public.role_permissions, public.user_roles and public.user_permissions. Do not create a second independent admin identity system.

Add a dedicated permission key: manage_service_launch_state.

- Grant it to the existing super_admin role.
- Delegated administrators may receive this permission explicitly only when the super admin intentionally grants it with global scope and, where appropriate, an expiry.
- Regional, fulfilment, marketplace, supplier, courier and rider roles do not gain it by implication.
- A role name or permission supplied in request JSON or editable user metadata is never trusted.
- Authorization must be checked from the server-side role/permission records for the verified actor at the time of mutation.
- The existing single-super-admin invariant remains intact.

A service-state mutation must be denied if the actor is inactive, has no current global authority, or the permission has expired or been revoked.

## 4. Mutation contract

Only an authenticated administrative Edge Function may invoke the restricted state-change database operation.

Required input:
- service_code;
- requested_state;
- reason;
- expected_version;
- idempotency key.

The actor identity must come from a verified Supabase Auth session, never from a user ID in the request body.

The database operation must:
1. Validate service code and requested state against fixed allow-lists.
2. Validate reason length and reject empty/whitespace-only reasons.
3. Re-check current actor authority against server-side role/permission records.
4. Lock the service configuration row.
5. Compare expected_version to the current version and reject stale concurrent edits.
6. Apply only the requested service's state change.
7. Increment the version and record actor/timestamp.
8. Append the immutable service-state event.
9. Append the matching administration audit records in the same database transaction.
10. Return the new safe state and version, never internal reason or privileged metadata.

The operation must be idempotent. A replay with the same idempotency key and identical request returns the original confirmed result; a conflicting reuse is rejected. A state update and its audit event must commit or roll back together.

A no-op request (new state equals current state) should not create a misleading change event. It may return the current state as an unchanged result after authorization and version validation.

## 5. Public availability projection

Customers need a small, non-sensitive projection for navigation and service information pages.

Allowed fields:
- service_code;
- public_state;
- approved public_message;
- effective_at;
- version.

Never expose:
- internal_reason;
- updated_by or admin identity;
- audit/event history;
- readiness checklist internals;
- internal incident notes;
- credentials, private provider data or secrets.

The preferred delivery mechanism is a public read-only Edge Function that returns only the two known service rows. The endpoint must not expose the private table or permit filtering to arbitrary schema/table names.

The public projection is informational only. It cannot authorize a checkout, order, gift issuance, reveal, redemption or fulfilment operation.

## 6. Enforcement points

The backend must enforce the current service state at every relevant entry point, including:

### Digital Gift Cards
- gift draft creation;
- payment initialization;
- payment confirmation and gift funding;
- gift activation and credential issuance;
- recipient reveal-session creation;
- redemption-session creation and redemption order reservation;
- any new redemption fulfilment request.

### Rewario Surprises
- Surprise draft/order creation;
- checkout/payment initialization;
- payment confirmation and order funding;
- procurement request creation and purchase approval;
- item reservation, picking and packing;
- parcel/carrier dispatch creation.

The implementation must classify each action as one of:
- new transaction (blocked unless state is enabled);
- existing obligation servicing (allowed under disabled/paused state when safe and authorized);
- refund/reversal/reconciliation/support (must remain available according to the underlying financial and legal obligations).

Do not apply a blanket service-state check to every function. That could strand existing paid customers when a service is paused.

## 7. Payment race and recovery rules

- A checkout must verify current service state immediately before creating or reserving a new payment attempt.
- The payment confirmation path must distinguish a payment initiated while enabled from a new payment attempt after the service was disabled.
- A valid provider-confirmed payment must never be silently discarded or labelled failed solely because the service state changed after payment initiation.
- If payment has been confirmed for a service that is now paused/disabled, the backend must reconcile the exact payment and preserve the customer's value/order obligation. It must not create new fulfilment work until safe policy permits it.
- Ambiguous provider outcomes remain pending/reconciling; never auto-create a second payment or silently fail over providers.
- Existing gift reveal, redemption and Surprise order servicing must follow explicit existing-obligation rules, not the current new-sales switch alone.

## 8. Emergency maintenance and geography

Keep a global emergency maintenance control separate from the two service switches. It must preserve access to essential support, existing-order servicing, refunds and reconciliation where technically possible.

Future geographic rollout can add country/state/city eligibility alongside service state. Geography must be a separate dimension and must not be encoded as additional service states or duplicate service rows.

## 9. Admin interface requirements

The super-admin interface should show one independent control card for each service with:
- current state and last effective time;
- explicit state selector;
- required reason field;
- current configuration version;
- confirmation step before applying a production change;
- last-change actor and audit reference for authorized administrators;
- a clear warning that pause/disable affects new transactions, not existing customer obligations.

The UI must display the server-confirmed result. Optimistic state changes are prohibited for production controls. A failed or ambiguous response must trigger a fresh read; it must not show a success state.

A readiness checklist may inform the operator, but must not silently change the launch state or represent legal approval.

## 10. Required test matrix

- Both services seed disabled.
- All four independent combinations are representable.
- Every state transition updates only the selected service.
- Invalid service codes and states are rejected.
- Missing/short reasons are rejected.
- Unauthorized and expired delegated permissions are rejected.
- User metadata and client-supplied actor IDs cannot grant authority.
- Stale expected_version conflicts are rejected.
- Concurrent changes serialize and do not overwrite each other.
- Idempotent replay returns the original result; conflicting key reuse is rejected.
- State and audit event roll back together on injected audit failure.
- Event history is immutable.
- Public projection contains only approved fields.
- Direct table reads/writes by anon/authenticated are denied.
- Every new-transaction Edge Function enforces the state.
- Existing paid gifts/orders, refunds, reversals and reconciliation remain serviceable while paused/disabled.
- Payment confirmation racing with a pause/disable is reconciled without losing a confirmed payment.
- Stale PWA/browser and direct API calls cannot bypass server enforcement.

## 11. Implementation sequence

1. Confirm Stage 9.5.104 migration and fulfilment regression tests pass in clean-database CI.
2. Create the next migration using the Supabase CLI migration generator.
3. Implement private configuration and immutable event storage, seed both services disabled, and add restricted grants.
4. Add permission seed and restricted transactional state-change RPC.
5. Add a public projection Edge Function and authenticated admin mutation Edge Function.
6. Add shared service-state enforcement helpers and integrate each transaction entry point with explicit new-vs-existing obligation semantics.
7. Add SQL, Edge Function, authorization, concurrency, idempotency and race-condition tests.
8. Add the admin UI only after the backend contract is verified.
9. Run the full clean migration bootstrap and all relevant regression workflows before considering the stage complete.

## Implementation boundary

This is a backend design contract. It is not an applied migration, deployed Edge Function, admin interface or live launch configuration. Both services remain unapproved for production launch until their separate operational readiness gates are satisfied.