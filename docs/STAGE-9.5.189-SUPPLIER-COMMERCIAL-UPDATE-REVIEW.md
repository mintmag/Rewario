# Stage 9.5.189 — Supplier commercial update requests and Rewario review

## Purpose
Allow suppliers to request controlled price and stock updates while keeping currently approved commercial terms unchanged until Rewario review.

## Supplier experience
- Request a new supply price, stock state, available quantity, lead time and/or offer validity for an existing supplier offer.
- Price changes require price-management permission.
- Stock, quantity, lead-time and validity changes require inventory-management permission.
- Owners and managers retain the appropriate management authority.
- View submitted commercial change requests and their review status.

## Rewario review
- Global supplier reviewers can approve or reject initial offers, product proposals and commercial update requests.
- Offer approval requires an active, verified, contracted supplier and a published eligible Rewario Marketplace product.
- Product proposal approval creates a canonical Rewario product in under-review status. A separate catalogue publication decision is still required.
- Commercial update approval updates the supplier offer and records price changes in the supplier price-history ledger.
- Rejected updates do not change the current offer.
- Every review decision is recorded in immutable supplier activity events.

## Security
- Supplier membership, tenant scope, role permissions, supplier activation, idempotency and request-state transitions are enforced server-side.
- Supplier change requests are private and have at most one open request per offer.
- No supplier can approve its own offer or commercial change.
- No direct client table writes are granted.

## Operational boundary
No supplier data is fabricated. Until real suppliers are recruited, verified and approved, the review queue may correctly remain empty.
