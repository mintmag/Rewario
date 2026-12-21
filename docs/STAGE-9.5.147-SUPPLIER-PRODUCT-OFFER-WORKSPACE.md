# Stage 9.5.147 — Supplier product-offer workspace interface

## Delivered

- Added a supplier-portal section titled **Your product offers**.
- Separated the two supplier activities: offering an existing Rewario Marketplace product and suggesting a new product for Rewario to review.
- Added the offer detail fields needed for the later secure workflow: product/reference, variant, supplier SKU, NGN supply price, minimum order quantity, stock position, available quantity, expected supply time, offer validity and supply notes.
- Added responsive styling consistent with the Rewario supplier portal.

## Current availability

The form is visibly marked as opening soon and all controls are disabled. No offer can be submitted or stored from this screen. This is intentional: the authenticated tenant-scoped offer APIs, atomic server-side mutations, list/review endpoints and audit trail must be completed before supplier commercial submissions are accepted.

## Data and security boundary

- Reuse the existing supplier product offers and product submissions schema from the foundational marketplace catalogue migration.
- Keep supplier costs, SKUs, quotes, stock and supply notes private to the supplier and authorised Rewario procurement roles.
- Do not expose supplier identity or procurement fields through public Marketplace responses.
- No browser-side table writes, simulated success, schema migration, production migration or provider activation.

## Next work

1. Inspect the full supplier offer/submission schema, grants, RLS and existing RPC inventory.
2. Implement the tenant-scoped server contract and atomic operations using existing schema where possible.
3. Build the supplier offer list/detail and controlled update/withdrawal journeys.
4. Build the Rewario procurement review and approval workspace.
5. Add integration tests before enabling supplier submissions.
