# Stage 9.5.208 — Surprises product add-on eligibility

Adds a read-only customer-safe endpoint for product add-ons to physical Surprises.

A product is listed only when it is published and marketplace-eligible, its category is active, an active availability record explicitly supports delivery to the selected Nigerian state and city, and at least one offer is approved, NGN-denominated, within its validity window, has a positive retail price and positive quantity, and has a stock update no older than 24 hours. The supplier must be verified, active, and have a signed agreement.

Supplier names and IDs, offer IDs, supplier SKUs, supplier costs, and procurement metadata are never returned. The endpoint does not reserve stock, create orders, or accept payment. The final order endpoint must revalidate every selection and persist immutable item snapshots before quoting.

This endpoint is discovery only. It is intentionally not yet wired into the customer order form because transactional product-order creation and product-aware quote calculation must be completed first.
