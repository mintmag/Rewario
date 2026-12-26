# Rewario Gifting, Redemption and Corporate Brand Architecture

## 1. Rewario Gifts — digital Value Gift Card

A Digital Value Gift Card always has a funded NGN value, a required personal message, a required recipient phone number and a required recipient WhatsApp number. Email is an additional optional notification channel. Media attachments are optional.

The sender chooses one of two modes:

### Free choice — Rewario Credit
- The sender funds the gift value as Rewario Credit.
- The recipient chooses among eligible participating merchant products, merchant locations, contracted partner experiences and enabled Rewario value services.
- Merchant products and merchant experiences are redeemed with the merchant/partner. Rewario does not procure or deliver merchant catalogue items.
- The recipient may split redemption across eligible options, subject to the available gift balance and each option's rules.

### Restricted gift
- The sender selects one eligible merchant product, partner service/experience or enabled value service.
- Merchant products must be published, gift-enabled listings at an active store owned by an active, verified merchant with a signed agreement and current price/availability.
- Partner experiences must have a published offer, an active verified provider, a current active agreement and current Nigerian availability.
- Airtime, data and utility gifts must use an enabled Rewario value-service option and its limits.
- The server validates the selection and stores an immutable selection snapshot. The browser never decides merchant eligibility, partner availability or the final amount.

### Digital brand and card design
- The envelope is always the official Rewario Signature envelope with the integrated ribbon-R seal. Personal senders cannot choose or replace the envelope.
- The inner card is separately selectable from the Rewario card collection.
- The card canvas is portrait 5:7 (600 × 840).
- Every card retains the Rewario logo. Corporate co-branding is additive; the Rewario logo must remain on the back.
- Recipient reveal still uses the sealed Signature envelope and the same physical card emerging from it.

## 2. Standalone Rewario value services

Airtime, data, electricity, television, internet and other approved value services must be purchasable without creating a gift. These are ordinary Rewario transactions, separate from Digital Gifts and Surprises. Provider integrations, payment confirmation, wallet debit, idempotency and reconciliation must be enabled before live transactions are advertised as available.

## 3. Rewario Surprises — physical fulfilment

- Every physical order includes a printed Rewario card. A card-only order is valid.
- A physical item is optional and may be selected only from Rewario's internal approved supplier/partner marketplace.
- Rewario is responsible for procurement, packing, production coordination and delivery.
- There is no cash-value or gift-amount field in Surprises.
- The card design, size tier, paper stock/weight, finish, folding, print sides, bleed and safe margins are selected from actual approved print specifications.
- Supplier identities, supplier offers, internal procurement costs and stock records are never exposed to customers.
- No product-only order is valid.
- Surprises packaging is always Rewario-branded and is not a customer-selectable envelope.

## 4. Corporate gifting

Corporate gifting includes both:
1. Corporate Digital Value Gift Cards, using the Digital Gifts funding and redemption rules.
2. Corporate physical Rewario Surprises, using the physical card and internal supplier marketplace rules.

Corporate customers may use an approved company brand profile to add company identity to the card. It never replaces Rewario identity. The Rewario logo is compulsory on every card and must appear on the back of corporate-branded cards. The Rewario Signature envelope and Rewario Surprises packaging remain fixed.

Corporate campaigns may support digital, physical or mixed services. Campaign configuration and approved brand snapshots are not proof that bulk gift issuance or card rendering has completed.

## 5. Catalogue separation — mandatory

| Catalogue | What it contains | What it is used for |
|---|---|---|
| Merchant redemption catalogue | Products and services from verified merchants and their active stores | Digital free-choice and restricted gifts; recipient redeems with the merchant |
| Partner experience catalogue | Published offers from active, verified, contracted partners | Digital free-choice and restricted experiences such as spa, dining, travel and approved flights |
| Rewario value-service catalogue | Enabled airtime, data, utilities and other value-service products | Digital restricted gifts and standalone Rewario purchases |
| Rewario Surprises supplier marketplace | Physical goods available for Rewario procurement and delivery | Physical Surprises only |

The merchant redemption catalogue must never read from or expose the private Surprises supplier marketplace.

## 6. Card design collection

The system collection is seeded with 320 renderer-backed design variants across 16 occasion families and 20 variations per family. These are theme/template variations rendered on the fixed 5:7 card canvas; they are not claims of 320 separately photographed or printed stock items.

Physical ordering still requires real, production-ready size, paper, finish, pricing and print-proof specifications. A design being visible in the collection does not imply that every size or finish is available for immediate printing.

## 7. Release gates

Do not enable live payment, wallet, VTU, utility, merchant redemption, partner booking, physical procurement or printer dispatch solely because a UI or draft endpoint exists. Each must pass provider configuration, server-side validation, reconciliation, idempotency, operational acceptance and end-to-end tests.
