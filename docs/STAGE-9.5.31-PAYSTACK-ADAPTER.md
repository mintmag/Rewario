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
