# Rewario gifting, redemption and fulfilment model

Status: Product architecture decision — approved 26 December 2026.

This document is the source of truth for separating Rewario Digital Value Gifts, standalone value services, and Rewario Surprises. These are related customer experiences, but they are not one marketplace or one fulfilment model.

## 1. Digital Value Gift Card

A Digital Value Gift Card always carries a funded value and a required sender message. Recipient SMS phone and WhatsApp phone are required and may be different. Photo, voice and video attachments are optional.

The sender chooses one of two modes:

### 1.1 Free-choice Rewario Credit

- The sender funds Rewario Credit and sends that value with the digital gift card.
- The recipient chooses what, where and how to redeem within the currently eligible Rewario merchant/partner redemption catalogue.
- Eligible catalogue entries can include participating merchant products and services (for example spa treatments and restaurant experiences) and approved partner services (including travel/flight experiences when enabled).
- Redemption takes place with the participating merchant or partner, using the approved redemption method and eligible location. Rewario does not procure, warehouse, deliver or fulfil the merchant's item.
- The recipient may choose among eligible merchants/partners and may split redemption where the applicable product rules permit.
- Rewario Credit, gift value, rewards points and cash balances are distinct ledger concepts. Rewards points must never be treated as Rewario Credit or gift value.

### 1.2 Restricted digital gift

- The sender selects a specific eligible merchant/partner item, experience or service, or a defined value-service gift such as airtime, data or a supported utility.
- The gift is restricted to the selected item/service and its terms, merchant/partner and eligible redemption method.
- Merchant/partner items must come only from the Digital Merchant Redemption Catalogue. They must never be sourced from the Rewario Surprises supplier marketplace.
- A restricted gift is not a Rewario-managed physical delivery order unless a separately approved service explicitly says so.

## 2. Standalone value services (not gifting)

Airtime, data and supported utility payments must also be available as standalone Rewario transactions. A customer can buy these for themselves or another beneficiary without creating a Digital Value Gift Card, envelope, gift message or gift recipient account.

Standalone purchases and restricted value-service gifts may share provider integrations and product catalogues, but must have distinct transaction purposes, accounting references, idempotency keys, receipts and reporting classifications.

## 3. Digital Merchant Redemption Catalogue

This is a customer-facing catalogue of participating merchants and partners, not a supplier-procurement marketplace.

Only eligible and approved merchant/partner listings may appear. Eligibility must be enforced server-side and include, as applicable:

- active merchant/partner status and signed agreement;
- approved products/services and current price/value rules;
- participating redemption locations and location-level availability;
- redemption method, restrictions, expiry/validity and any booking requirements;
- merchant/partner settlement and reconciliation configuration.

Customers must not see supplier identities, wholesale costs or procurement details from the separate Surprises marketplace. Merchant redemption should be verified by an appropriate secure voucher, QR, reference, POS or partner API workflow. A displayed listing alone is not proof of redemption.

## 4. Rewario Surprises — physical fulfilment

- A physical Rewario card is mandatory in every Surprises order.
- A sender may order the physical card alone.
- A sender may optionally add one or more physical products selected from Rewario's internal approved supplier/partner marketplace.
- Rewario manages procurement, packaging, fulfilment and delivery for added physical products.
- There is no cash-value amount field and no product-only order.
- Every physical card requires a selected card design and production specification, including supported size, paper stock/texture, print finish and any approved finishing options.
- Rewario's physical card and packaging identity remains present. The sender's message is required; media attachments are optional.
- Supplier identity, supplier offer IDs, wholesale cost and procurement data remain private from customers.

The Surprises supplier marketplace is internal sourcing for Rewario-managed fulfilment. It is not the Digital Merchant Redemption Catalogue.

## 5. Non-negotiable catalogue boundary

| Experience | Source of selectable items/services | Who fulfils? |
|---|---|---|
| Free-choice Digital Value Gift | Approved merchant/partner redemption catalogue | Merchant/partner; recipient redeems with them |
| Restricted digital item/experience gift | Approved merchant/partner redemption catalogue | Selected merchant/partner |
| Restricted airtime/data/utility gift | Approved value-service catalogue/provider | Configured VTU/utility provider |
| Standalone airtime/data/utilities | Standalone value-service catalogue/provider | Configured VTU/utility provider |
| Rewario Surprises physical item | Internal approved supplier/partner marketplace | Rewario manages procurement and delivery |
| Rewario Surprises card-only | Approved physical card design and print catalogue | Rewario manages printing and delivery |

Never query the Surprises supplier marketplace to populate digital gift redemption options. Never treat merchant walk-in redemption as Rewario physical procurement or delivery.

## 6. Implementation safeguards

- Keep digital gift value, Rewario Credit, Rewards points, standalone purchase amount, merchant voucher value and Surprises order total separate in schema, ledger and reporting.
- The browser may request a product/service ID and quantity; the server resolves eligibility, price, merchant/partner, location and fulfilment terms from trusted records.
- Do not trust client-supplied prices, merchant IDs, supplier IDs, availability, discount or fulfilment status.
- Use server-side idempotency, payment verification, redemption state transitions and immutable audit records.
- Keep provider API credentials server-side.
- Do not expose unavailable services as bookable. A catalogue item is selectable only when its partner, location, price, terms, fulfilment and operational integrations are active.
- A standalone utility purchase must not accidentally create a gift, and a gift redemption must not be reported as a standalone purchase.
