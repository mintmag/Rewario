# Stage 9.5.113 — Preserve core value services and corporate gifting

## Product scope confirmation

This stage records two approved product requirements as binding Rewario scope. It is a feature-preservation and architecture clarification stage, not a claim that the complete VTU or corporate systems are already implemented.

## Everyday value services remain core

Rewario remains a multi-service platform. Airtime and mobile data purchases remain standalone core customer journeys, not merely gift redemption options. Electricity, television subscriptions, internet and other approved bill/value services remain independently configurable product categories.

The customer journeys must preserve network/product selection, recipient details, amount or bundle selection, clear price/fee confirmation, payment, provider fulfilment, receipts, transaction history and support. Backend design must use verified provider outcomes, idempotent transaction state transitions, reconciliation for uncertain outcomes, safe retries and auditable reversals/refunds. Provider integrations and categories are not described as live until configured and tested.

Gift redemption to airtime/data is a distinct path from an ordinary customer top-up. Both may use approved VTU fulfilment infrastructure, but gift-ledger authorisation and value accounting must remain separate from ordinary purchase/payment accounting and Rewario Points.

## Corporate card gifting and design studio

Corporate gifting is approved as a distinct organisation-scoped capability, not merely optional company-name personalisation.

The planned studio covers digital inner gift cards and physical book-fold cards, with corporate logo, company name, brand colours, campaign/event identity, controlled co-branding, reusable templates and preview. It must preserve Rewario's signature identity and keep digital envelope, digital inner card and physical print card as separate design families.

Corporate workflows include verified organisation profiles, authorised administrators, single and bulk recipient gifting, import validation and duplicate detection, sample preview, maker-checker approvals, budgets/spend limits, campaign/cost-centre references, per-recipient lifecycle tracking and privacy-aware reporting. Organisation roles and tenant isolation must be enforced server-side; corporate access never implies platform Super Admin access.

Physical corporate cards remain subject to verified print-size compatibility, production readiness, packaging, delivery coverage and trusted quotes. Bulk fulfilment must not be promised until capacity and pricing are verified.

## Updated preservation sources

- `docs/MASTER-PRODUCT-ARCHITECTURE-FEATURE-REGISTER.md`: sections 19 and 20 now define the detailed requirements.
- `README.md`: product principles now explicitly preserve standalone everyday value services and corporate gifting.

## Implementation status

This stage updates the approved scope register only. Existing VTU integrations and transaction journeys must be audited before any changes; no provider is activated, no payment flow is changed, and no live database or deployment is touched. Corporate organisation schema, card studio, bulk workflow, approvals, budgets and reporting remain future implementation work with separate migrations, tests and UI.
