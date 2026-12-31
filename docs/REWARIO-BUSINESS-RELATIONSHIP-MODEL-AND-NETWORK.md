# Rewario business relationship model and public network

**Decision status:** Approved product architecture  
**Applies to:** Rewario Marketplace, Rewario Gifts, Rewario Surprises, service gifting, merchant redemption and logistics.

## 1. The four business relationship roles

Rewario uses distinct commercial and operational roles. A legal business may hold more than one role, but each role has its own onboarding, agreement, permissions, records, performance measures and settlement/fulfilment rules.

### Suppliers
Suppliers provide products that Rewario may procure for Marketplace-led physical Surprises. Their catalogue submissions, quotes, availability, purchase orders, delivery to Rewario, goods receipt, quality checks, invoices, disputes and supplier settlements belong to the private procurement workflow. Supplier identity, wholesale prices, internal SKUs, contacts, procurement terms and sourcing notes are not customer-facing Marketplace data.

### Redemption merchants
Merchants accept and fulfil eligible Rewario digital gift redemptions. They may operate one or many physical stores or service locations. Merchant onboarding includes legal verification, approved customer display identity, store coverage, eligible offers, redemption methods, settlement terms, agreements, staff access, suspension and termination. Customers see only approved public merchant identity, eligible products/services, locations, availability and redemption instructions.

### Service partners
Service partners provide giftable services, such as airline ticket gifting, mobility/ride-fare gifting, accommodation, events and experiences. Each service category has its own provider capability, commercial approval, customer terms, availability, recipient information, confirmation, cancellation/refund and reconciliation rules. A proposed service or provider is not presented as available until it is approved and operational.

### Logistics partners
Logistics partners provide contracted transport and delivery capabilities for Rewario Surprises and other approved physical fulfilment. Courier companies, their dispatch teams and riders have separately scoped access to assigned jobs, parcel identifiers, chain-of-custody events, delivery instructions and proof of delivery. They do not receive supplier procurement access or unrelated customer/gift information.

## 2. Multi-role business identity

A business may be both a supplier and a redemption merchant, or hold another combination of approved roles. Rewario must maintain one verified legal-business identity where appropriate and separate role-specific relationships beneath it. Do not duplicate or merge role permissions merely because the legal company is the same.

Role changes require the appropriate due diligence, agreements, approval and audit trail. A supplier does not automatically become a merchant, a service partner or a public Marketplace store. A merchant does not automatically become a product supplier. A logistics contractor does not gain access to procurement or redemption settlement.

## 3. Marketplace and physical Surprise procurement journey

1. A supplier submits products, variants, catalogue data, pricing/quotes, availability and supporting details.
2. Rewario reviews product quality, commercial terms, availability, fulfilment suitability and retail pricing.
3. Rewario publishes approved products in one unified customer-facing Rewario Marketplace catalogue.
4. A sender chooses a product and sends it as a physical Rewario Surprise, subject to availability and destination.
5. Rewario confirms the final customer price, service/delivery charges, delivery options and timing before payment.
6. After confirmed payment and procurement approval, Rewario issues the purchase order or approved procurement instruction.
7. The supplier fulfils its supply obligation to Rewario or the designated Rewario-controlled receiving point.
8. Rewario records goods receipt and quality checks, then arranges premium packaging and dispatch.
9. An approved logistics partner transports the parcel and records custody/delivery events.
10. The recipient receives the Surprise; Rewario remains responsible for customer communication, support and order resolution.

Direct supplier-to-recipient delivery is not the default. It requires a separately approved fulfilment model, customer disclosure, privacy controls and auditable hand-offs.

## 4. Digital gift redemption journey

1. Sender sends a value-based digital Rewario Gift.
2. Recipient reveals the gift and chooses from eligible redemption options.
3. Rewario identifies approved merchant offers and locations for the selected redemption.
4. Merchant verifies the redemption through the authorised reference, QR or other approved method.
5. Rewario records the fulfilment and settles the merchant under the applicable agreement.
6. Rewario handles customer support, disputes, reversals and reconciliation.

Gift redemption value is not the same as ordinary customer wallet credit or a normal marketplace checkout balance.

## 5. Service gifting

Service partners are managed separately from physical product suppliers and redemption merchants. A future airline or mobility service must not be described as bookable or affiliated with a named provider until commercial approval, technical integration, terms, support and operational tests are complete. Service-gift value, fare/price quotes, booking confirmation, recipient consent, provider references, cancellations and refunds require their own auditable lifecycle.

## 6. The Rewario Network — public logo presentation

The public website reserves a dedicated footer area titled **The Rewario Network**. It can display approved logos under separate headings:
- Marketplace suppliers
- Gift redemption merchants
- Service partners
- Delivery partners

Publication rules:
- Display a logo only when the relationship is active and the business has expressly authorised public logo use.
- A prospect, pending application, unsigned agreement, inactive relationship or unapproved provider must never appear.
- Do not imply endorsement, sponsorship or a wider partnership than the actual agreement permits.
- Do not publish private supplier/procurement identities merely to make the network appear larger. The business must separately approve public display.
- Use the approved public display name and supplied/approved logo asset. Link to a business website only where the business has approved that link.
- Rewario administrators must eventually manage category, display order, active state, public name, logo asset, link and evidence of display permission.
- Hide the entire logo area when there are no approved entries. Do not show empty category headings, generic logo placeholders or invented sample brands.

The footer renderer currently starts with an empty approved-logo list, so it displays no network claims until approved records are supplied. The management/API workflow will be implemented with the business relationship administration surfaces.

## 7. Architecture and acceptance requirements

- Separate supplier, merchant, service-partner and logistics-partner portals/workspaces and role scopes.
- Support multi-role businesses without cross-role privilege escalation.
- Keep Marketplace product identity and public retail information separate from supplier identity, wholesale price and procurement records.
- Maintain supplier offer/quote, procurement approval, purchase order, receiving, quality, invoice, dispute and settlement records.
- Maintain merchant locations, redemption eligibility, verification, redemption, settlement and disputes.
- Maintain service-provider capability, quotes, booking/fulfilment, cancellation and reconciliation.
- Maintain logistics job assignment, parcel hand-off, scan events, proof of delivery and exception management.
- All business status changes and public logo publication require authorised actions and immutable audit records.
- Public logo presentation must be permission-gated and fail closed when permission, active relationship or approved asset is missing.

## 8. Implementation status

- Supplier governance and initial supplier portal work exist in the current architecture branch; supplier offers, quotations, procurement approvals, purchase orders, receiving and catalogue import remain subsequent code-first work.
- Merchant governance, onboarding, agreements, stores, listings and initial portal work exist in the current architecture branch; merchant redemption and settlement operations remain subsequent work.
- Travel and ride-fare customer pages are coming-soon information pages; no airline or mobility provider is connected.
- The homepage footer has a reserved, hidden-until-populated Rewario Network logo area. Its initial approved list is empty; no partner logo or affiliation is claimed.
- This document records product architecture; it does not authorise a production migration, provider activation, external partnership claim or pull-request merge.


## 9. Supplier offer workspace — implementation boundary

The supplier portal includes an initial product-offer interface contract for two supplier actions:
- Offer an existing Rewario Marketplace product for procurement consideration.
- Suggest a new product for Rewario's catalogue review.

The form fields cover supplier price in NGN, minimum order quantity, stock position and quantity, expected supply time, offer validity and supply notes. These are private commercial details. They must never be returned by customer-facing Marketplace endpoints or exposed to merchants.

The controls remain disabled until the tenant-scoped server workflow is complete. The next implementation must provide authenticated membership/capability checks, supplier ownership validation, product/variant validation, idempotent offer submission, append-only activity records, list/detail endpoints, controlled update/withdrawal, Rewario procurement review, maker-checker approval where required and audit. Direct table writes from the browser are prohibited.

Existing catalogue schema includes supplier product offers and supplier product submissions. Before adding any schema change, inspect the full existing constraints, grants, RLS and indexes and reuse those tables rather than creating competing supplier catalogue tables.


## 10. Supplier purchase-order visibility

The supplier portal now has a read-only purchase-order view backed by a JWT-protected Edge Function. Each request requires an active membership for the selected supplier and checks the supplier's active, verified and signed-agreement state. Query scope is fixed to that supplier ID on the server.

The returned projection is intentionally limited to the supplier's own purchase order reference/status, relevant lifecycle dates, currency and order lines (product snapshot, supplier SKU, quantities and agreed costs). It excludes internal metadata, customer information, delivery address snapshots, supplier contact snapshots and Rewario internal notes.

This does not permit supplier order acknowledgement, confirmation, dispatch, invoice submission, claims, or direct database writes. Those operations require separate server-side transactional workflows, audit events and idempotency controls.
