# Stage 9.5.105 — Rewario Operations Network architecture decision

## Decision

Rewario will use one platform, one identity system, one backend and one operational data model, with separate role-gated portal experiences. We will not build independent supplier, rider and staff apps at this stage.

The architecture must support three delivery channels without a redesign:

1. Approved independent riders, only where the legal operating/contracting arrangement permits them.
2. Approved, appropriately licensed third-party courier and logistics operators.
3. Rewario's own delivery team/fleet, activated only after the required legal and operational approvals.

**Launch recommendation:** use licensed logistics companies as the primary delivery channel. Onboard independent riders into a controlled registry, but do not dispatch them until their legal status, contracting structure, insurance and operating coverage have been verified. Keep Rewario's own-fleet capability dormant until the economics and regulatory position justify it.

This is a platform architecture decision, not a determination that Rewario or an individual rider is already licensed to provide courier services. Confirm the applicable NIPOST/CLRD category and contracting model before live dispatch.

## Portal experiences

All portals are responsive, mobile-first web/PWA experiences under the Rewario platform. They share authentication and backend services but have independent navigation, permissions and data projections.

### 1. Rewario Admin & Operations

- Supplier, courier company, rider and staff onboarding review.
- City/state coverage and service-area configuration.
- Procurement queue, quote comparison, purchase approval and supplier performance.
- Fulfilment board, item and parcel custody, dispatch assignment and exception handling.
- Delivery monitoring, proof-of-delivery review, disputes, cancellations and refunds routing.
- Role/permission administration, audit history, operational reports and reconciliation.
- Manual override is permitted only through explicit permission, reason capture and audit logging.

### 2. Rewario Staff Portal

- Assigned picking, item verification, card printing, message/card matching, packing and quality-control tasks.
- Scan the item identity at each custody transition.
- Verify the complete recipient/order/package match before sealing.
- Handover parcels to a carrier using a separate parcel identity.
- Staff see only orders, recipient details and operational fields required for their assigned station and work queue.

### 3. Supplier Procurement Portal

This portal reuses the existing supplier and supplier-offer catalogue; it must not create a second supplier catalogue.

- Supplier owner/manager/staff accounts are separate from rider accounts.
- Suppliers receive only the procurement requests assigned to their supplier organisation.
- A request contains the required product/variant, quantity, specification, target delivery/collection deadline, quote/confirmation deadline and permitted fulfilment instructions.
- Supplier accepts, declines, quotes or confirms availability; Rewario staff approves the commercial commitment.
- Supplier sees no gift reveal PIN, redemption secret, sender payment details, unrelated products/orders or unnecessary recipient details.
- Where delivery to Rewario is required, the supplier receives Rewario's collection/receiving instructions. Direct-to-recipient fulfilment is a separately approved mode, never an automatic default.
- Supplier identity, supplier price and source relationship remain private from Rewario Surprises customers.

### 4. Courier Company Portal

- Company application, business verification, licence evidence, insurance, contract and coverage review.
- Company managers invite and manage their own authorised dispatch staff/riders, subject to Rewario approval.
- Company receives only assigned delivery jobs and the minimum data needed to fulfil them.
- Job acceptance, pickup, transit, delivery attempt, exception and proof-of-delivery events.
- Rewario can suspend a provider or disable dispatch without deleting historical records.

### 5. Rider Portal

- Application and identity verification; contact details; city/coverage; vehicle and capacity information; emergency contact where justified; licence/permit/insurance evidence where applicable.
- Manual approval and periodic re-verification. Registration is not dispatch approval.
- Availability toggle, eligible job offers, accept/decline, pickup scan, delivery status, recipient contact through a privacy-preserving relay where available, proof of delivery and incident reporting.
- Rider sees no sender payment information, gift secrets, procurement price, supplier identity or unrelated customer records.
- A rider can see the recipient's delivery details only for an assigned active job and only for the necessary time. Access is revoked or masked after completion, subject to operational/legal retention requirements.
- Earnings and payout statements are separate from customer checkout and Rewario stored value. No rider wallet is implied by this architecture.

### 6. Customer tracking experience

- Customers see Rewario order status and relevant delivery milestones.
- Customer-facing Rewario Surprises pages never disclose supplier identity, supplier address, procurement cost, internal SKU, internal rider notes or staff-only identifiers.
- Customer tracking uses a separate customer-safe tracking reference. Internal item, parcel, delivery-job and provider references are not exposed as authorisation credentials.

## Identity and chain of custody

Keep four identities separate:

1. **Surprise item identity** — identifies one exact purchased line item. Stage 9.5.104 establishes this.
2. **Parcel identity** — identifies a physical package. One parcel may contain several item identities; one order may be split across several parcels.
3. **Delivery job identity** — identifies one transport assignment for a parcel or approved parcel group.
4. **Provider/rider identity** — identifies the courier company and the specific authorised person responsible for custody.

Every custody event records the exact entity, previous/current state, actor, timestamp, station/location reference where justified, idempotency key and evidence reference. Corrections are compensating events; operational history is not silently overwritten.

QR/barcodes contain only opaque lookup identifiers. A scan never authenticates a person, grants access, reveals recipient details or marks delivery complete on its own. The server verifies authenticated actor, role, assigned scope, current state and idempotency before recording an event.

Before sealing, staff must reconcile every item in the parcel to the order and intended recipient. At carrier handoff, staff reconcile the parcel to the delivery job and carrier/rider. At delivery, proof is attached to the delivery job and the associated parcel; item delivery status is derived from parcel/job outcomes, not from an unverified client assertion.

## Procurement and dispatch policy

### Procurement

- Rewario creates a procurement task from a paid and fulfilment-eligible Surprise item.
- Eligible suppliers are selected from approved supplier offers and operational coverage; price, stock and lead time must be reconfirmed.
- A supplier quote or acceptance is not a purchase approval. Rewario's authorised procurement role approves the commercial commitment.
- Supplier fulfilment is tracked separately from customer order status.
- Failed sourcing returns to the procurement queue for an alternate approved supplier or customer-service resolution; it must not silently substitute a materially different product.

### Dispatch

- First release: operations staff manually select an approved provider/rider from eligible coverage and capacity.
- Next release: system recommends candidates using service area, distance where available, availability, capacity, promised delivery window, reliability, price and current workload. Staff retain approval/override controls.
- Later: supported carrier APIs/webhooks can create, update and reconcile external jobs. Provider callbacks are authenticated, deduplicated and mapped to Rewario's canonical delivery states.
- No automatic assignment to an unverified, suspended, expired or out-of-coverage operator.

## Permission and privacy boundaries

Roles are separate: Rewario admin, operations manager, procurement officer, fulfilment staff, customer support, supplier owner/manager/staff, courier company manager/dispatcher, rider and customer. A person may hold more than one role only through explicit grants; supplier/rider access never implies Rewario staff access.

Enforce permissions server-side in Edge Functions and database policies, not merely by hiding portal screens. Use scoped access by organisation, assigned job, station and city/state where appropriate. Keep audit events for onboarding decisions, sensitive-data access, assignment, overrides, scans, status changes, evidence review and payout reconciliation.

Collect only data needed for verification and fulfilment. Protect identity documents and proof-of-delivery media in private storage with short-lived signed access. Define retention/deletion rules and privacy notices before onboarding. Complete a Nigeria Data Protection Act compliance review for the controller/processor roles and vendor contracts.

## Delivery and procurement rollout sequence

1. Complete and validate item identity/checkpoint migration 052 on clean CI; do not apply it to live Supabase until migration review and explicit release approval.
2. Define the canonical operations roles, provider eligibility, city coverage and audit scopes.
3. Add database foundations for courier organisations, rider applications, operational assignments, parcels, parcel-item membership, delivery jobs and immutable delivery events. Reuse existing supplier, supplier-offer, marketplace product and Surprise order/item records.
4. Implement authenticated staff operations endpoints and role/assignment enforcement.
5. Implement procurement task/quote/approval flow against existing supplier offers.
6. Implement internal fulfilment/staff portal and label printing/scanning.
7. Implement courier-company onboarding and controlled job handoff.
8. Implement rider onboarding and portal; activate dispatch only after compliance verification.
9. Add manual dispatch board, recipient-safe tracking and proof-of-delivery review.
10. Add dispatch recommendations, carrier integrations, payout reconciliation and later optional Rewario fleet management.

Each stage requires migration smoke tests, authorization tests, idempotency tests, cross-tenant isolation tests and clean-bootstrap CI before it is considered complete.

## Explicit non-goals for the first release

- No separate native rider app.
- No public supplier directory for Rewario Surprises.
- No supplier access to complete customer gift records.
- No automatic procurement purchase without Rewario approval.
- No automatic rider dispatch before provider eligibility checks.
- No GPS tracking that runs continuously in the background; location is collected only when justified by an active delivery workflow and disclosed to the user.
- No rider wallet or automatic cash-out until payout, tax, dispute and reconciliation controls are designed.

## Regulatory and operational gate

NIPOST/CLRD's published guidance says courier/logistics operators require the relevant licence and distinguishes national, regional and State/Special SME scopes. Rewario must confirm whether its own activities, rider model and any subcontracting arrangement require a licence or another category before live operations. Third-party operators must provide verifiable current licensing and insurance evidence appropriate to their actual service scope. This document is an architecture decision, not legal advice or a licence.

## Current implementation boundary

Stage 9.5.105 records the approved architecture and rollout decision. It does not create live portals, onboard a provider, dispatch a rider, activate a carrier integration or change the live Supabase project. Database and application implementation follow in later validated stages.
