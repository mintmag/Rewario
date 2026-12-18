# Stage 9.5.31 — Paystack primary provider adapter

## Provider decision

Paystack is the initial primary Nigerian collection provider. Flutterwave remains the planned secondary provider and is not automatically activated or used for silent fallback.

The decision is based on published Nigerian local collection pricing: Paystack lists 1.5% + ₦100 (₦100 waived below ₦2,500; capped at ₦2,000), while Flutterwave lists 2%. Pricing and eligibility must be rechecked against Rewario's merchant agreements before launch.

## Adapter

`supabase/functions/_shared/payment-providers/paystack.ts` provides:
- Server-side transaction initialization in NGN minor units (kobo).
- Server-side transaction verification by Rewario reference.
- Strict validation of returned checkout URL, reference, amount and currency fields.
- Legacy raw-body HMAC-SHA512 webhook signature verification.
- Safe provider error messages and request timeout.
- No browser access to provider credentials.

## Required Edge Function secrets

Configure separately for test and production environments:
- `PAYSTACK_SECRET_KEY`

For the newer timestamped webhook signature, configure a dedicated `PAYSTACK_WEBHOOK_SIGNING_SECRET` and implement its timestamp/key-rotation verification before switching to that header. Until then, retain Paystack's legacy `X-Paystack-Signature` verification using the secret key. Do not delete the API secret while relying on the legacy signature.

## Financial boundaries

This adapter does not create a payment transaction, update a payment status, post a ledger entry, or activate a gift. Those operations require a subsequent trusted orchestration layer and database transaction/RPC. A browser redirect is never proof of payment. Fulfilment must compare the verified provider reference, exact amount, currency, customer and internal transaction before a single idempotent issuance.

## Not yet activated

No provider credentials have been requested, stored, or deployed. No live/test provider request has been made. No provider registry rows or payment routes have been seeded. No Supabase migration has been applied. Flutterwave backup routing is not yet implemented.

## Timestamped webhook-signature hardening

The adapter now also verifies Paystack's current `Paystack-Signature` format:
- Uses the exact raw request bytes, prefixed by the supplied Unix timestamp and a period.
- Uses the separate `PAYSTACK_WEBHOOK_SIGNING_SECRET` (the `whsec_` secret), never the API secret for this signature mode.
- Enforces a five-minute timestamp tolerance.
- Parses all `v1` signatures and accepts a valid signature during secret rotation.
- Uses constant-time byte comparison for the signature.
- Retains legacy `X-Paystack-Signature` verification with `PAYSTACK_SECRET_KEY` for installations that have not enabled the timestamped signing secret yet.

The new signature verifier is covered by regression tests for valid signatures, raw-body tampering, stale timestamps, and multiple signatures during key rotation. Shared CI will run these tests through the existing Paystack test entry in `.github/workflows/shared-tests.yml`.

Paystack documentation: https://paystack.com/docs/payments/webhooks/

This still does not activate a webhook endpoint or fulfil gifts. The endpoint must verify the signature, independently verify the payment with Paystack, and then call a single atomic database operation for payment confirmation and gift-value issuance. The signing secret must be stored as a Supabase Edge Function secret and must never be committed to this repository.

## Atomic payment-to-gift funding RPC

Repository migration: `supabase/migrations/030_atomic_paystack_gift_funding.sql`

Adds the service-role-only RPC:

`public.confirm_paystack_gift_payment(uuid, text, bigint, text, text, text)`

The function accepts only a server-verified Paystack result and locks the payment, gift and gift-value account before any financial mutation. It verifies:
- The payment is routed to the registered `paystack` provider.
- The payment purpose and related entity identify a gift.
- The merchant and provider references both match the verified reference.
- The verified amount and NGN currency exactly match the immutable payment.
- The verified customer email matches the payment's recorded customer email.
- The sender, gift amount, currency and currency exponent match.
- The gift is still awaiting payment and has no other payment association.
- The gift-value account is active, in the correct currency and still unfunded.

Within one PostgreSQL transaction it links the gift to the payment, follows the enforced `draft → payment_pending → paid` gift lifecycle, posts the issuance through the existing append-only gift ledger function, marks the payment `succeeded`, and records a sanitized immutable verification event. The normal gift-status triggers record both lifecycle transitions. Any failure rolls back all of those changes. A repeat call returns a read-only replay only when the original successful payment has its matching issuance ledger entry.

**Important lifecycle boundary:** this operation funds the gift but does not activate or deliver it. The draft's random placeholder credential hashes remain unissued. A later secure activation workflow must generate and replace them and establish the recipient delivery process before reveal or redemption is enabled. This avoids marking a gift active while it has no usable recipient credentials.

Only `service_role` can execute the RPC; `anon` and `authenticated` are explicitly denied. The migration is committed to the draft PR only and has not been applied to Supabase. A dedicated PostgreSQL 16 CI fixture and smoke suite now exercises successful funding, duplicate replay, amount mismatch rejection, both gift lifecycle transitions, and rollback when the gift-value account is unavailable.

## Regression correction

A CI run exposed that an injected webhook signing secret bypassed the same `whsec_` format validation applied to environment secrets. The adapter now validates both sources through one path. The regression test remains in `paystack.test.ts` and must pass in the latest CI run before this stage is considered verified.

