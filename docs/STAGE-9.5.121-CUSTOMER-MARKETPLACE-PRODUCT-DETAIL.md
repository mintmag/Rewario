# Stage 9.5.121 — Customer Marketplace product detail experience

## Delivered
- Added an accessible native dialog for customer-facing product details from the published marketplace catalogue.
- Product details include available public description, category, brand, product type/condition, gift eligibility, delivery requirement and warranty information.
- Shows the regional availability projections returned by the catalogue endpoint, including supported delivery/collection modes where supplied.
- Added keyboard-native dialog dismissal, explicit close control, backdrop dismissal, responsive layout and reduced-motion-safe presentation.
- Uses text-only DOM insertion for catalogue fields; no supplier identity, supplier offer, procurement price, internal SKU or private storage path is rendered.
- Keeps the distinction between catalogue guidance and a confirmed quote/order explicit.

## Important boundaries
- This is a catalogue detail view, not a checkout or product reservation.
- No price is fabricated; final pricing and availability must be resolved by a trusted quote/order workflow.
- Merchant identity and exact store locations are not yet returned by the current customer-safe catalogue endpoint. They must be exposed only through a separately authorised, customer-safe fulfilment availability service after destination confirmation.
- Gift restriction selection, cart, order creation, payments, stock reservation and merchant/store choice remain future stages.
- No live Supabase project, payment provider, fulfilment provider or deployment was modified.
