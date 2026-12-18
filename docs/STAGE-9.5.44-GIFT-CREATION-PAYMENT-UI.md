# Stage 9.5.44 — Rewario Gifts Draft and Payment UI

## Delivered
- Adds customer-facing value-first digital gift creation.
- Captures amount, sender message, optional recipient name/email/WhatsApp/SMS, display mode, company branding, optional scheduled delivery and explicit recipient-notification consent.
- Keeps recipient WhatsApp and SMS numbers separate.
- Sends only the strict create-gift contract; sender identity, country, currency, gift status and balances remain server-derived.
- Adds authenticated frontend service wrappers for create-gift, create-payment and verify-payment.
- Adds safe, exact-host checkout URL validation for Paystack and Flutterwave.
- Uses separate idempotency keys for gift draft creation and payment creation. The pending gift/payment reference is kept in tab-local session storage; no reveal PIN or redemption secret is stored there.
- Defaults payment to Paystack. Flutterwave remains visibly unavailable until its backup route is enabled; the UI does not silently switch providers.
- Adds a payment-return screen that asks the backend to verify directly with the assigned provider. A browser redirect is never treated as proof of payment.

## Lifecycle boundaries
- Draft creation returns an unfunded gift.
- Payment creation returns a hosted checkout URL only.
- Gift value is not treated as funded until the server verifies the provider transaction and the atomic funding RPC succeeds.
- Activation and credential delivery remain server-controlled. The browser never receives reveal PINs or redemption secrets.
- Recipient notifications are requested only when the sender explicitly attests that the recipient has consented.

## Required configuration before a live payment
- Populate the public Supabase URL and publishable key in `js/runtime-config.js`.
- Configure Supabase Auth Site URL and callback allow-list.
- Configure the server-side Paystack API and webhook secrets, callback URL, and enabled Nigeria Paystack route.
- Configure the trusted payment return URL in the provider's server-side environment.
- Verify that the required migrations have been applied to the target environment through the approved deployment process.

No secrets, provider activation, real payment or live deployment are performed by this stage.
