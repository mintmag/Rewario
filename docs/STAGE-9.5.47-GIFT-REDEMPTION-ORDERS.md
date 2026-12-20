# Stage 9.5.47 — Gift Redemption Catalogue and Order Foundation

## Delivered
- Adds a distinct recipient gift-redemption catalogue, separate from marketplace supplier procurement and separate from Rewario Partner Services.
- Seeds Nigeria-first NGN options for airtime, mobile data, merchant vouchers and partner services. All options are disabled by default.
- Adds `reserved_balance_minor` to gift value accounts and enforces that reserved value cannot exceed the actual account balance.
- Adds `gift_redemption_orders` with immutable option snapshots, request details, idempotency keys, order state, authorization-session reference and eventual ledger entry reference.
- Adds a service-role-only reservation RPC that requires an active, unexpired redemption-scoped access session.
- Adds a fulfilment RPC that releases the reservation and posts the ledger debit atomically after trusted fulfilment confirmation.
- Adds a failure/cancellation RPC that releases reserved value without debiting the ledger.
- Updates the gift ledger function so ordinary debits cannot spend value already reserved for pending orders.

## Financial invariants
- Reserving value does not change the gift account's actual balance and does not create a ledger debit.
- The gift's displayed remaining value is the unreserved amount.
- Fulfilment confirmation converts the reservation into a ledger debit in one database transaction.
- Failed or cancelled orders release their reservation and restore the available amount without a compensating ledger entry.
- Idempotency prevents duplicate reservations and duplicate fulfilment debits.
- A gift becomes partially redeemed or redeemed only after fulfilment is confirmed.

## Activation boundary
- The four seeded redemption options remain disabled.
- No airtime/data provider, merchant partner, voucher supplier or partner-service integration has been activated.
- There is not yet a public redemption-order endpoint or recipient option-selection UI; those are the next implementation steps.
- No live Supabase migration or production deployment has been performed.
