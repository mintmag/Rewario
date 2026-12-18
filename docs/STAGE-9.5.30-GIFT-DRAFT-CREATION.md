# Stage 9.5.30 — First Rewario Gifts vertical: draft creation

## Scope

This stage implements the first server-side Rewario Gifts operation: an authenticated customer can create an **unfunded digital gift draft** in Nigeria (NGN).

The endpoint is `POST /functions/v1/create-gift`.

## Request contract

Required headers:

- `Authorization: Bearer <Supabase access token>`
- `Content-Type: application/json`
- `Idempotency-Key: <unique 16–200 character key>`

Required JSON fields:

- `amount`: positive NGN decimal string; no floating-point JSON number.
- `sender_message`: 1–10,000 characters.

Optional fields:

- `recipient_name`
- `recipient_email`
- `recipient_whatsapp_phone`
- `recipient_sms_phone`
- `sender_display_mode`: `named`, `anonymous`, or `company`
- `sender_display_name`
- `company_name`
- `company_logo_url` (HTTPS only; company mode only)
- `scheduled_delivery_at` (future ISO-8601 time with an explicit timezone)

The server determines sender identity from verified Supabase Auth. Country and currency are fixed to the active Nigeria/NGN configuration in this first vertical slice. Unknown properties are rejected, including client-supplied user IDs, payment IDs, status, currency, country and balances.

## Financial and lifecycle boundaries

- The gift is inserted with status `draft`.
- `remaining_value_minor` is zero.
- The gift value account trigger creates a zero-balance account.
- The database gift-created trigger records the lifecycle event.
- No payment transaction is created or marked paid.
- No Rewario Credit or wallet is debited.
- No gift value ledger issuance is posted.
- No reward points are granted.
- The API response explicitly reports `funding_status: unfunded` and `value_available_for_redemption: false`.

A later payment/activation stage must verify payment and atomically issue gift value through the gift ledger before the gift can become redeemable.

## Credentials and delivery

The existing database requires hashes for both reveal and redemption credentials. Draft creation generates independent random 256-bit values, stores only SHA-256 hashes, and discards the raw values. These are **unissued draft placeholders**: they are not returned, delivered, or usable by a recipient. The later activation/credential-delivery stage must replace them with real recipient credentials before delivery.

This stage sends no SMS, WhatsApp, email, or voice call. It does not create recipient access sessions. Reveal and redemption remain separate operations and separate secrets.

## Security and reliability

- Verified Supabase user identity; request-body identity is never trusted.
- Service-role client is created server-side only and is not returned or logged.
- Persistent PostgreSQL rate limiting: 10 requests per authenticated user per 5 minutes.
- Persistent idempotency with request fingerprint, ownership token and lease.
- Gift reference is deterministic for the scoped idempotency key, allowing recovery after uncertain database responses without duplicate gift rows.
- Audit event is persisted after the gift row is confirmed.
- Response and idempotency replay contain no PIN, redemption secret, access token or provider credential.
- Shared Edge Function wrapper enforces POST, CORS, request IDs, safe errors and no-store/security headers.

## Verification

The gift-draft contract test suite covers exact NGN minor-unit parsing, separate recipient WhatsApp/SMS numbers, anonymous/company display rules, unknown-field rejection, amount and logo validation, scheduled delivery and deterministic gift references.

No migration is introduced or applied by this stage. No Supabase project migration or production deployment is performed.
