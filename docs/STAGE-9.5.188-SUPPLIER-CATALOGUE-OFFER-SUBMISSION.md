# Stage 9.5.188 — Supplier catalogue offer and product proposal submission

## Purpose
Enable an approved supplier to submit commercial offers against existing published Rewario Marketplace products and propose new products for Rewario review. Supplier onboarding and product submissions are independent of partner recruitment progress; empty supplier catalogues are normal before launch.

## Supplier experience
- Browse published Rewario Marketplace products only.
- Submit a supplier offer with SKU, optional supplier-facing product description, currency, supply price, recommended retail price, MOQ, stock state, quantity, lead time and validity.
- Propose a new product with category, brand, type, SKU/barcode, description, optional specifications and indicative price.
- Review the supplier account's own offers and proposals.
- Offer and proposal forms are permission-gated in the portal and independently checked server-side.

## Controls
- Active supplier membership and active, verified, signed-agreement supplier status are required.
- Product offers require a published, marketplace-eligible Rewario product and active currency.
- One active submitted, under-review or approved offer per supplier/product/variant is allowed.
- Offer submissions are idempotent and write initial price history and immutable supplier activity events.
- New product proposals remain supplier submissions; they do not create customer-visible catalogue products.
- Supplier clients have no direct table write permissions; writes occur through service-only security-definer RPCs.

## Rewario boundary
A supplier's offer is not a customer listing, merchant redemption location, payment, or purchase order. Rewario approval and a separate procurement/order process are required.
