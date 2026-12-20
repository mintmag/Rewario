# Stage 9.5.109 — Transaction Entry-Point Enforcement Plan

## Purpose

Implement authoritative service-state checks at database transaction boundaries. Stage 9.5.108 introduced the configuration API and a fail-closed readiness gate. This stage defines the enforcement boundary required before either service can be enabled.

The readiness rows created by migration 053 remain false until the complete matrix below is implemented and its regression tests pass. Do not enable a service by manually editing private readiness data.

## 1. Concurrency model

A service-state check must participate in the same PostgreSQL transaction as the business write it protects.

The shared database guard must:
- accept only the two fixed service codes;
- lock the corresponding configuration row with a shared row lock;
- require the enabled launch state;
- raise a stable, classifiable error when the service is disabled, coming soon or paused;
- fail closed if the configuration row is missing.

The administrative state-change RPC already locks the same configuration row for update. The shared lock therefore serializes a new transaction against a concurrent pause/disable: whichever obtains its lock first completes first. A transaction must not check a flag in one HTTP request and write the business record in a later independent request.

## 2. Digital Gift Card entry points

### New gift drafts

Protect insertion of a new digital_gifts row in draft/payment-pending state. The check belongs in a database trigger or an atomic create RPC, not only in the create-gift Edge Function.

An idempotent retry that recovers the exact already-created gift is not a new insert and must continue to return the original result. It must not create a second gift.

### New payment reservations

Integrate the guard into reserve_digital_gift_payment only on the path that creates a new payment transaction. Reuse of a previously reserved canonical payment must retain its existing identity and must not create a second payment.

### Provider checkout initialization

Integrate the guard into claim_payment_checkout_initialization only when a not-started initialization is about to claim a new provider checkout attempt.

- A ready initialization may return the already-persisted hosted checkout URL.
- An expired/unknown initialization must remain unknown; never create a second provider checkout merely because the service state changed.
- A new provider initialization must not begin after pause/disable.
- Provider callbacks and verification of an already-initiated payment must continue to reconcile valid outcomes.

### Existing gifts

Reveal, notification delivery, redemption-session creation, redemption reservation, fulfilment, refunds, reversals and support for already-paid gifts remain serviceable during pause/disable according to their own authorization and safety checks. Do not apply a blanket state guard to all gift endpoints.

## 3. Rewario Surprises entry points

Protect creation of a new Surprise order draft, including card-only, product-only and product-plus-card order types. The guard must run in the same database transaction as the order insert.

Do not block fulfilment of an already-paid Surprise order when the service is paused or disabled. Procurement confirmation, picking, packing, card printing, parcel creation, dispatch, tracking, delivery confirmation, return handling, support and refunds are existing-order servicing operations and follow their own state/authorization rules.

Any future customer action that creates a genuinely new paid Surprise obligation must be added to the enforcement matrix before the service readiness gate is enabled.

## 4. Actions that must remain available

Pausing or disabling new sales must not strand existing customer obligations. Maintain access to:
- valid provider payment confirmation and reconciliation;
- paid-gift credential issuance and notification recovery;
- recipient reveal and eligible redemption;
- paid Surprise procurement and fulfilment;
- delivery tracking and proof-of-delivery;
- customer support and dispute handling;
- refunds, reversals and financial reconciliation.

Each endpoint must distinguish a new sale from servicing an existing obligation. Avoid using one broad service-enabled condition for every operation.

## 5. Regression test matrix

For each service independently:
- disabled blocks a new draft;
- coming-soon blocks a new draft;
- paused blocks a new draft;
- enabled permits a valid new draft;
- a missing configuration row fails closed;
- direct table insert cannot bypass the state check;
- two concurrent requests cannot cross a pause/disable boundary;
- changing one service does not affect the other.

Digital Gift Card-specific:
- disabled/paused blocks a new payment reservation;
- an existing canonical payment can be safely recovered without duplicate payment creation;
- a ready checkout initialization is returned without another provider call;
- a not-started checkout initialization cannot begin after pause/disable;
- unknown initialization remains fenced;
- provider callbacks still reconcile an already-initiated valid payment;
- paid gift reveal/redemption/refund remains serviceable.

Rewario Surprises-specific:
- all order types are blocked for new drafts when not enabled;
- an idempotent retry returns the same existing order;
- a paid order can continue procurement, fulfilment and delivery after pause/disable.

Security and concurrency:
- stale browser/PWA requests cannot bypass server checks;
- service-role direct writes still encounter database triggers;
- shared row locks serialize with administrative state changes;
- no public projection exposes internal readiness or audit information.

## 6. Test fixture compatibility

Existing payment and gift regression fixtures run against a disposable database. Where they intentionally test a live transaction path, they must explicitly set the relevant service to enabled and set its enforcement readiness only within that isolated fixture after the enforcement migration exists.

Do not weaken production defaults to accommodate tests. Production seed state remains disabled and readiness remains false until separately approved.

## 7. Readiness promotion

A later migration may mark digital_gift_cards ready only after:
- gift draft insert protection is installed;
- payment reservation and checkout initialization are guarded;
- the regression matrix passes;
- payment callback and existing-gift servicing tests pass.

A later migration may mark rewar​io_surprises ready only after:
- all Surprise order insert paths are protected;
- existing paid order fulfilment remains available;
- the regression matrix passes.

Readiness promotion must be migration-controlled, reviewed and independently verifiable. It must not be available as a customer-facing or ordinary admin API action.

## Implementation boundary

This is the enforcement plan. It does not claim the transaction guards have already been installed. Migration 053 deliberately prevents either service from being enabled until the enforcement work is complete and readiness is explicitly promoted by a later reviewed migration.