# Stage 9.5.210 — Standalone airtime preview validation

## Customer journey
- Kept airtime and data as standalone value services, separate from digital-gift redemption.
- Added a shared, pure validation contract for Nigerian mobile numbers and airtime requests.
- The normaliser accepts local 11-digit numbers and international +234 / 234 forms, returning a canonical local number for display.
- Airtime preview validation enforces a supported network and an integer NGN amount between ₦50 and ₦500,000.
- The customer page now uses the shared service helpers instead of maintaining a second copy of the phone-number and amount rules.

## Safety and provider boundary
- The helper returns a preview_only request descriptor; it does not contact a VTU provider, create a payment, debit Rewario Credit or claim fulfilment.
- Data bundles continue to come only from the authenticated server catalogue endpoint. No bundle, price or provider success is fabricated.
- Payment, airtime/data fulfilment, webhook reconciliation and provider failover remain disabled until partner approval and separate end-to-end integration work.

## Regression coverage
- Extended the customer airtime/data regression test to assert that the shared number and airtime validators are used and that preview mode remains separate from provider purchase operations.
- This repository change has not yet been reported as CI-passed; the relevant workflow must complete before this stage is considered verified.

## Release boundary
- No migration, hosted Supabase change, provider activation, payment, Vercel deployment or production release was performed.