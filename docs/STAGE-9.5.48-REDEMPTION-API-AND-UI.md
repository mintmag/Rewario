# Stage 9.5.48 — Recipient Redemption APIs and Interface

## Delivered
- Adds a public recipient API to list enabled redemption options using a short-lived redemption-scoped access token.
- Adds a public recipient API to create idempotent redemption requests.
- Validates gift reference, scoped token, option code, amount in minor units, idempotency key and the permitted redemption-detail fields.
- Applies persistent source-IP and per-gift rate limits.
- Routes reservation through the service-role-only SQL RPC from migration 046.
- Adds the recipient UI for selecting an enabled option, entering an amount and supplying only the details required by that option.
- Supports repeated, split-value requests while unreserved gift value remains.
- Shows available value separately from the original gift value.
- Shows each accepted request as pending fulfilment; the UI does not claim that airtime, data or vouchers have already been delivered.

## Financial boundary
- A redemption request reserves value and reduces the available amount.
- The account balance and financial ledger are not debited at request time.
- A trusted fulfiller must confirm fulfilment through the service-role-only RPC before the ledger debit is posted.
- Failed or cancelled requests release the reservation.
- The seeded airtime, data, merchant-voucher and partner-service options remain disabled by default. The UI therefore reports that no options are available until the corresponding provider/merchant fulfilment route is approved and configured.

## Security and deployment
- All recipient endpoints remain account-free and have JWT verification disabled only in their explicit Supabase function configuration entries.
- Each endpoint uses the scoped redemption session, strict validation, rate limiting and service-role-only database access.
- Reveal PIN, redemption secret and access token are never included in URLs or order details.
- No provider or merchant has been activated, and no live Supabase migration or Edge Function deployment has been performed.
