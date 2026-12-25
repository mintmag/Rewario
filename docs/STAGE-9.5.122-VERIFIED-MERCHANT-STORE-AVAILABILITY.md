# Stage 9.5.122 — Verified merchant stores and product-level availability

## Delivered

- Added a merchant retail/redemption network separate from the existing supplier/procurement system.
- Added verified merchant identity records, public-facing display names and individual store locations tied to Rewario's Nigeria state/city reference data.
- Added store-level product listings with customer retail price, availability state, delivery/collection modes, and explicit gift-order eligibility.
- Added database integrity controls for product/variant ownership, listing price bounds, location references and listing validity.
- Enabled RLS and revoked direct anonymous/authenticated table access. Trusted service-role access is retained; customer reads go through a bounded public Edge Function.
- Added `list-marketplace-product-stores`, which requires a published Rewario product and returns only listings for active stores and merchants that are verified, active and have a signed agreement.
- The endpoint accepts a Nigerian state and city selection, validates that the city belongs to that state, and returns the merchant's public name, store name/address, optional public phone, indicative price and fulfilment modes.
- Merchant prices and availability checks older than 24 hours are excluded. Prices are returned as minor-unit strings and are sorted without floating-point arithmetic.
- Added customer UI in the Marketplace product detail view for state/city selection and participating store discovery.
- Added CI type-check and clean local migration-bootstrap/security smoke coverage. Migration count expectations now include migration 061.

## Separation and privacy guarantees

- The customer-facing merchant network is not the supplier directory.
- The endpoint does not select supplier records, supplier offers, wholesale costs, supplier SKUs, procurement notes, private storage paths or internal merchant verification documents.
- Only approved public merchant identity and store details are shown to customers.
- No store listing means no availability claim. The interface does not invent a merchant or store.
- Store prices and stock are indicative until a future trusted quote/order workflow confirms them for the recipient's exact address.

## Not yet delivered

- No merchant onboarding or admin approval UI.
- No merchant self-service portal.
- No store/listing CRUD workflow, inventory sync or partner feed import.
- No location geocoding, distance sorting, map view or "nearest store" claim.
- No live stock reservation, order creation, payment, fulfilment, settlement or refunds.
- No gift sender product-restriction selector or recipient redemption choice workflow.
- No seeded merchant records or store records are invented; this stage requires approved merchant onboarding and real store/listing data before results appear.

## Release boundary

Migration 061 is committed for review and local CI only. No production Supabase project was migrated, no live merchant was activated, no payment/fulfilment provider was configured and no deployment was performed.
