# Rewario — Paystack test configuration

## Current integration

Rewario uses Paystack as its primary Nigerian payment collection provider. The existing server-side flow:

1. Authenticates the signed-in Rewario customer.
2. Reads the gift amount and customer identity from Rewario's database.
3. Creates one immutable Rewario payment reference.
4. Initializes Paystack-hosted checkout using integer kobo.
5. Verifies the payment directly with Paystack.
6. Checks the exact reference, amount, NGN currency and customer email.
7. Processes a signed webhook and independently verifies the transaction before atomic gift funding.

A browser redirect or a webhook message alone is never treated as proof of payment.

## Credential mapping

Configure these names in Supabase Edge Function secrets. Do not add values to source files, SQL migrations, GitHub Actions logs or browser configuration.

| Credential from Paystack | Supabase secret name | Required now |
| --- | --- | --- |
| Test secret API key, prefix `sk_test_` | `PAYSTACK_SECRET_KEY` | Yes |
| Test webhook signing secret, prefix `whsec_` | `PAYSTACK_WEBHOOK_SIGNING_SECRET` | Yes, for the current timestamped webhook signature |
| Test public key, prefix `pk_test_` | `PAYSTACK_PUBLIC_KEY` | No, hosted checkout does not use it |
| Restricted test key, prefix `rk_test_` | Not used by this flow | No |

The restricted key is not a replacement for the full secret key used by the current transaction-initialize and transaction-verify adapter. The adapter now rejects a restricted key if it is supplied where the full secret key is required.

## Safe setup sequence

1. In the Paystack Dashboard, remain in **Test Mode**.
2. Rotate the test secret API key and webhook signing secret because their previous values were shared in a chat.
3. In the Supabase Dashboard for the Rewario project, open **Project Settings → Edge Functions → Secrets** (the menu wording may vary).
4. Add the replacement test API key as `PAYSTACK_SECRET_KEY`.
5. Add the replacement test webhook signing secret as `PAYSTACK_WEBHOOK_SIGNING_SECRET`.
6. Save the secrets. Never paste them into GitHub or a customer-facing page.
7. Configure the Paystack test webhook URL only after the Edge Function has been deployed and the final public endpoint is confirmed.
8. Keep all Paystack provider routes disabled until the repository migrations have been reviewed and applied in the intended test environment.

## Current activation boundary

The repository already contains the Paystack checkout adapter, payment orchestration, verification endpoint, signed webhook receiver, idempotency controls and atomic gift-funding path. This commit only hardens API-key type validation and documents how to configure the supplied test credential types.

The credentials shared in the conversation have **not** been copied into GitHub or installed in Supabase. No payment request, test charge, migration, function deployment, route activation or live transaction has been performed as part of this setup.

A test payment must not be treated as real money, and test-mode success must never activate a production gift. Production credentials and production routes require a separate approval and configuration process.

## References

- Paystack API keys: https://paystack.com/docs/developer-tools/api-keys/
- Paystack webhooks: https://paystack.com/docs/payments/webhooks/
