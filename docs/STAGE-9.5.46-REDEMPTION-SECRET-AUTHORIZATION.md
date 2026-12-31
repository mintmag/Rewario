# Stage 9.5.46 — Separate Recipient Redemption-Secret Authorization

## Delivered
- Adds a strict public `authorize-gift-redemption` authorization endpoint for recipients who do not have a Rewario account.
- Accepts only the gift reference and the separate 20-character redemption secret.
- Verifies the redemption secret using the gift-scoped HMAC-SHA256 scheme and constant-time comparison.
- Applies persistent rate limits per source IP and gift reference.
- Records failed attempts without recording the submitted secret.
- Adds migration 045 and a service-role-only RPC that creates a short-lived redemption-scoped access session only for opened or partially redeemed gifts with remaining value.
- Stores only the SHA-256 hash of the temporary access token; the raw token is returned once and kept in tab session storage.
- Adds a separate redemption-secret form to the recipient reveal page.

## Important lifecycle boundary
This stage **authorizes access only**. It does not deduct gift value, create a redemption order, issue a voucher, send airtime/data, or claim that a partner service has fulfilled anything. The verified session is prepared for the next redemption-catalog and order-fulfilment stages.

## Security
- Reveal PIN and redemption secret are purpose-bound HMACs and cannot be interchanged.
- The reveal endpoint never accepts the redemption secret.
- The redemption endpoint never accepts or returns the reveal PIN.
- Both public endpoints have JWT verification disabled only because recipients do not need accounts; each endpoint performs its own HMAC verification, persistent rate limiting and service-role-only database RPC.
- No raw credential or access token is written to database rows or logs.
- No live migration or Edge Function deployment has been performed.
