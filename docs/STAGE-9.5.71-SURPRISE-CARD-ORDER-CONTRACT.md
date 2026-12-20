# Stage 9.5.71 — Rewario Surprises Card-Only Order Contract

## Product boundary
Rewario Surprises is a physical-delivery service, separate from digital Rewario Gifts. This stage establishes the first server-side input contract for a personalized printed card that can be sent on its own. A physical product is not required.

## Implemented
- Added a strict allow-listed request parser for card-only orders.
- Requires recipient name, international phone number, delivery state/city/address and a personal card message.
- Supports optional recipient email/WhatsApp, delivery area/landmark/instructions, design reference and sender/recipient display names.
- Defaults to preserving the surprise and making no advance recipient call.
- Requires explicit authorisation before any pre-delivery recipient call preference can be selected.
- Validates delivery dates and privacy booleans.
- Rejects client-supplied sender identity, order status, totals, product fields and unknown fields.
- Explicitly rejects product-only and product-plus-card order types until their procurement and pricing workflows are implemented.

## Not activated
This is a validation contract only. It does not create an order, calculate a quote, collect payment, schedule delivery, print a card, contact a recipient or activate a delivery provider. Those operations require their own trusted backend workflows and tests.

## Validation
Dedicated Deno regression tests cover card-only orders, contact consent, privacy defaults, invalid inputs and rejected client-controlled fields. Shared CI type-checks shared modules; the test is added to the shared regression suite.

No live database, provider, customer communication or production deployment was changed.
