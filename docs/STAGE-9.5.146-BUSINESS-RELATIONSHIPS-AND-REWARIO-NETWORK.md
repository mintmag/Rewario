# Stage 9.5.146 — Business relationship model and Rewario Network

## Objective

Record and begin implementing the approved distinction between Marketplace suppliers, digital-gift redemption merchants, service partners and logistics partners. Reserve a public website area for approved business logos without suggesting relationships that do not yet exist.

## Changes

- Added `docs/REWARIO-BUSINESS-RELATIONSHIP-MODEL-AND-NETWORK.md` defining each relationship, multi-role business identity, Marketplace procurement, digital gift redemption, service gifting, logistics fulfilment and public logo-display controls.
- Updated the homepage footer with a dedicated, initially hidden **The Rewario Network** area.
- Added `js/rewario-network.js`, a safe DOM renderer that accepts only entries with an approved category, HTTPS logo URL, active relationship and explicit public-display approval. It uses text-safe DOM APIs and does not render arbitrary HTML.
- Added `css/rewario-network.css` for a restrained premium footer logo presentation.
- The approved logo list is intentionally empty. The section remains hidden until genuine approved entries are available; there are no sample brands, empty headings or implied affiliations.
- Updated the master product architecture feature register with the binding decision and implementation status.

## Role boundaries

1. Suppliers provide products and participate in private procurement workflows.
2. Redemption merchants accept eligible digital gift redemptions at approved stores/locations.
3. Service partners provide separately approved giftable services.
4. Logistics partners transport and deliver Rewario orders.

A business may hold multiple roles, but each role retains separate authorisation, agreement, records and operational controls.

## Verification and safety

- Confirm the footer container is hidden when the approved list is empty.
- Confirm only active, explicitly authorised public logo records can render.
- Confirm invalid category, non-HTTPS logo URL, inactive relationship or missing display approval is rejected.
- Confirm the homepage continues to work without a directory API or any external provider.
- No database migration, production deployment, provider activation, logo publication or PR merge is part of this stage.

## Remaining work

- Add a private Rewario Network administration surface with permission evidence, approval, ordering, category, publication and withdrawal controls.
- Add a server-authorised public directory endpoint and connect the footer renderer to it.
- Implement supplier offer/quote, procurement approval, purchase order, receiving and dispute workflows.
- Continue the distinct merchant redemption and service-partner operational workflows.
- Implement courier-company and rider dispatch/chain-of-custody workflows.
