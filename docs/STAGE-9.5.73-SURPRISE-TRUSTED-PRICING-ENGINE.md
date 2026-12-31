# Stage 9.5.73 — Rewario Surprises trusted card pricing engine

## Implemented

Added `supabase/functions/_shared/surprise-pricing.ts`, a deterministic pricing calculator for physical card-only orders.

It requires eight explicit, server-supplied price components:

- Physical card base price
- Printing
- Rewario-branded packaging
- Delivery
- Rewario service fee
- Other explicitly identified fees
- Tax
- Discount

All monetary values are integer NGN minor units (kobo). The calculator rejects floating-point, decimal, negative, malformed and overlong amounts. Every component must be explicitly present, including a zero-valued component, so missing configuration cannot silently become a free service.

The result includes:
- Separate totals matching the existing `surprise_orders` financial columns.
- A line-by-line pricing breakdown.
- The pricing rule and component IDs/codes used for each line.
- Calculation and expiry timestamps.
- A versioned, reproducible JSON pricing snapshot.
- A total calculated without floating-point arithmetic.

The engine deliberately fixes the physical product subtotal at zero for `card_only`; it does not mix physical Surprises with digital Rewario Gifts or product procurement.

## What is not yet activated

This commit is the pure calculation engine and regression suite. It does not yet load active admin-configured rules, select a delivery zone, persist a quote, update an order, or create a checkout session. Those operations require the trusted quote endpoint and atomic persistence stage.

No prices have been invented or seeded. The existing printing, packaging, delivery and pricing tables contain configurable structures, but this repository work does not assume that a live catalogue has been populated or that a delivery destination is serviceable.

No payment provider, production credentials, migration, live database or deployment was changed.

## Validation

The shared CI workflow now runs `surprise-pricing.test.ts` and type-checks the module with the shared Edge Function modules. Confirm the GitHub Actions result for the resulting commit before treating the tests as passed.
