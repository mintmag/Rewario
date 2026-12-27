# Recipient-approved redemption shortfall — foundation

## Current behavior
A redemption item priced above the recipient's available Rewario gift value is blocked. No extra payment is collected and the gift is not silently debited.

## Foundation added
Migration `20261226130000_recipient_redemption_top_up_foundation.sql` creates private records for:
- The server-captured item/listing/merchant/variant and committed-price snapshot.
- Item total, gift contribution and exact shortfall in minor currency units.
- A short-lived quote and unique idempotency key.
- The exact terms/amount breakdown accepted by the recipient, with a SHA-256 digest and approval timestamp.
- The future redemption-order and payment-transaction links.
- A fail-closed checkout control.

## Deliberately not enabled
The checkout control is created as `FALSE`, and its constraint prevents it being switched on by this migration. No payment transaction is created. No checkout URL is returned. No redemption is fulfilled by this foundation.

The next implementation stages must add service-role-only quote/approval operations, extend Paystack and Flutterwave webhook reconciliation to recipient top-ups, and require a server-verified successful payment before fulfilment. They must also test duplicate webhooks, provider timeouts, quote expiry, recipient decline, changed listing prices, payment mismatch and payment retry behavior.

Do not enable co-payment or change the recipient-facing blocked message until those stages and their integration tests pass.
