# Stage 9.5.133 — Standalone value-services transaction domain

## Implemented

- Added a provider-neutral domain contract for Rewario's standalone airtime, data, electricity, television and internet value-service categories.
- Added strict request allow-list validation and NGN-only amount validation in integer minor units.
- Added Nigerian mobile-number normalization for airtime/data recipient numbers without attempting to infer the mobile network.
- Requires a selected data product code for data purchases.
- Added an explicit transaction lifecycle and transition guard, including a non-terminal `unknown` state that must be reconciled.
- Added a provider adapter interface with distinct submit and lookup operations.
- Added an outcome normalizer that never authorizes blind resubmission after accepted, processing or uncertain provider responses.
- Added Deno regression tests and registered them in shared infrastructure CI.

## Important boundaries

This is a shared domain foundation, not a live VTU service. It does not create transactions, charge customers, debit a wallet, call a provider, deliver airtime/data, process electricity/TV/internet bills, or claim any category is enabled.

Still required before customer launch:

1. Select and contract a primary Nigerian VTU/bill provider and a separately configured backup.
2. Implement a server-owned product/network catalogue and provider-specific adapters, credentials, health checks and routing policy.
3. Add the transaction ledger, atomic payment-to-fulfilment transition, idempotency records, provider callback verification and reconciliation worker.
4. Add safe retry/reversal/refund rules for definitive failures and uncertain outcomes.
5. Build the customer airtime, data and bill journeys, receipts, history and transaction-linked support.
6. Add operational monitoring, settlement reconciliation, limits, pricing and admin controls.
7. Test against provider sandboxes and obtain explicit approval before any live provider or production activation.

Gift redemption remains a separate authorisation and value-accounting flow. It may reuse a provider adapter only after its own ledger and redemption controls authorise the fulfilment.

## Release boundary

No provider was selected or activated. No customer payment route, production Supabase project, production migration, deployment or live transaction was changed.
