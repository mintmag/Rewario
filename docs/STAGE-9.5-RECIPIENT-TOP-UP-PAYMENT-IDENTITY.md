# Stage 9.5 — Recipient Top-up Payment Identity

## Delivered in this stage

- Adds a dedicated `redemption_top_up` purpose to the central payment transaction ledger.
- Adds the `gift_redemption_top_up` related-entity type so top-up payments cannot be confused with sender gift purchases.
- Binds any future approved top-up quote to an authenticated recipient account.
- Requires the approving account to match the recipient account for approved, checkout-pending, paid, failed-payment and refunded quote states.
- Adds a recipient lookup index for service-side reconciliation.
- Extends the existing recipient top-up smoke test to verify the payment identity and approval binding.

## Guest-recipient boundary

A recipient who reveals a gift without creating an account can still use any redemption route fully covered by the available gift balance. A shortfall payment requires a signed-in, email-verified recipient account. The sender is never substituted as the payer, and the guest's access session is not treated as payment identity.

## What is not enabled

This is a database identity contract, not a working co-payment checkout. It does not create payment transactions, initialize a Paystack or Flutterwave checkout, mark a quote paid, or authorize fulfilment. Existing payment webhooks still process sender gift purchases only. The top-up checkout switch remains false.

## Remaining implementation gates

1. Add service-role-only quote and approval RPCs that bind the exact listing, merchant, variant, committed price, gift contribution and shortfall.
2. Add a dedicated top-up checkout initialization lifecycle with idempotency and duplicate-session fencing.
3. Add Paystack and Flutterwave webhook reconciliation that independently verifies the exact transaction reference, amount, currency, recipient and quote.
4. Make fulfilment reject every top-up-backed order until the corresponding top-up payment is server-confirmed.
5. Add failure, expiry, decline, refund, retry and duplicate-event tests plus recipient-facing consent UI.
6. Enable checkout only after end-to-end tests and the required provider credentials/configuration are verified.

No production migration or deployment is part of this stage.


## Recipient shortfall disclosure — safe interim behaviour

The existing redemption endpoint now distinguishes an insufficient gift balance from other reservation conflicts. When a validated item costs more than the currently unreserved gift value, the server re-reads the gift-value account and returns the exact item price, available gift contribution and additional amount required in minor currency units. The recipient page renders all three amounts in NGN.

This is disclosure only. The response explicitly says no payment was taken, no redemption order was reserved, and recipient approval/secure checkout are not yet enabled. The balance read is informational and does not reserve funds; the existing atomic redemption reservation remains the only authority for a covered redemption. A future checkout must still create an immutable quote, capture authenticated recipient consent and reconcile a verified provider webhook before fulfilment.
