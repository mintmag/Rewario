# Stage 9.5.53 — Recipient Redemption Order Status

## Delivered
- Adds `list-gift-redemption-orders`, an account-free endpoint for recipients to check the status of their redemption requests.
- Requires the same short-lived, redemption-scoped access token issued only after verification of the separate redemption secret.
- Confirms the gift reference, active session scope, revocation state and session expiry before reading orders.
- Returns a bounded list of the latest 50 orders with status, option label, amount and lifecycle timestamps, plus remaining gift value.
- Does not return submitted phone/network/offer details, provider references, actor IDs, access-token hashes, reveal credentials or redemption-secret hashes.
- Uses persistent IP rate limiting and generic unavailable responses to avoid disclosing whether a gift/session exists.

## Security and accounting
- This is a read-only status endpoint; it cannot reserve, fulfil, fail, cancel or debit gift value.
- The database ledger remains authoritative. Reserved value is debited only after trusted fulfilment confirmation.
- A valid current redemption session for the gift authorises status viewing for that gift; no Rewario account is required.

## Activation boundary
- No provider is activated and no live database migration or deployment is performed.
