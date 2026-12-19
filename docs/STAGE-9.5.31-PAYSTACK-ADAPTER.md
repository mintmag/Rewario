# Stage 9.5.31 — Paystack primary provider adapter

## Provider decision

Paystack is the initial primary Nigerian collection provider. Flutterwave has a separate secondary-provider implementation, but its routes remain disabled until explicitly configured and activated. It is never used for silent fallback.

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

Configure `PAYSTACK_WEBHOOK_SIGNING_SECRET` for Paystack's timestamped `Paystack-Signature` header. The receiver also supports the legacy `X-Paystack-Signature` header using `PAYSTACK_SECRET_KEY` when the timestamped header is absent. Keep the API secret because it is also required for server-to-server transaction initialization and verification. Configure `PAYSTACK_CALLBACK_URL` only when a real HTTPS Rewario callback URL is available; it is optional to the provider adapter and must never be guessed.

## Financial boundaries

This adapter does not create a payment transaction, update a payment status, post a ledger entry, or activate a gift. Those operations require a subsequent trusted orchestration layer and database transaction/RPC. A browser redirect is never proof of payment. Fulfilment must compare the verified provider reference, exact amount, currency, customer and internal transaction before a single idempotent issuance.

## Not yet activated

No provider credentials have been requested, stored, or deployed. No live/test provider request has been made. Provider registry and route seed migrations exist in the repository, but have not been applied to Supabase. Provider routes remain disabled.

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

Supabase config at `supabase/config.toml` disables gateway JWT verification for `paystack-webhook` only. This is required because Paystack cannot present a Rewario user JWT; the endpoint authenticates requests using the provider signature. All customer payment functions retain the default JWT verification.

The public `supabase/functions/paystack-webhook/index.ts` endpoint verifies the timestamped or legacy signature against the exact raw request bytes, deduplicates provider events, independently verifies the transaction with Paystack, and calls the atomic funding RPC. Only `charge.success` events are considered for gift funding. Unknown references and unrelated event types are acknowledged without fulfilment. A failed event can be retried; processed events are read-only duplicates. The signing secret must be stored as a Supabase Edge Function secret and must never be committed to this repository.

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



## Webhook payload validation

The signed webhook receiver uses a shared strict parser for the event name, payment reference and provider transaction ID. It rejects malformed objects, missing references, non-numeric IDs and unsafe integer IDs before attempting payment lookup. Parser regression tests cover valid numeric and numeric-string IDs plus malformed payload cases.

## Additional retry and redirect hardening

- Payment-reference reservation recovery now accepts the interrupted state where the payment row exists but `provider_reference` is still null. It restores the original immutable merchant reference and refuses to overwrite a different provider reference.
- Paystack checkout initialization now parses the returned URL and requires the exact `https://checkout.paystack.com` host, with no credentials or non-standard port. Deceptive prefix-host URLs are rejected before they can be returned to a customer.
- Regression tests cover interrupted reference recovery, conflicting references, and hostile checkout hostnames.

## Authenticated payment orchestration

Two authenticated Edge Functions are now implemented:

- `create-payment`: accepts a gift ID, supported payment method, and an optional explicit provider choice. Paystack remains the default and uses the enabled primary route. Flutterwave can be selected only as a separate provider choice when its non-primary backup route is explicitly enabled. It verifies the signed-in sender, requires a confirmed account email, reads the gift amount/currency from the database, and creates or safely recovers one provider-bound payment reference. It uses persistent rate limiting and idempotency. The gift is linked to the pending payment before Paystack checkout is initialized. Checkout URLs are stored in sanitized provider response metadata so a completed initialization can be recovered after an interrupted client response.
- `verify-payment`: accepts only the payment transaction ID, checks ownership, identifies the provider already immutably assigned to that payment, verifies directly with that provider, compares the exact reference, amount, NGN currency and customer email, and then calls the provider-specific restricted atomic funding RPC. Non-success provider states never issue gift value.

The payment functions are type-checked in CI. The webhook endpoint is also included in that type-check. These are repository implementations only: no API keys have been entered, no Paystack requests have been made, and no production endpoint has been deployed.


**Flutterwave webhook signature detail:** the current Flutterwave documentation specifies an HMAC-SHA256 over the raw request body and a Base64 digest in the `flutterwave-signature` header. The adapter implements that format; it does not use the older direct `verif-hash` equality approach.

## Provider registry and routing seed

Migration `031_paystack_nigeria_provider_seed.sql` registers Paystack and creates Nigeria/NGN routing rows for card, bank transfer, bank account and USSD. It stores only the Edge Function secret name, never a credential value. The four routes are created disabled so a database migration cannot accidentally activate collections before the operator configures secrets and reviews the route. Existing primary routes are preserved. The isolated PostgreSQL 16 seed test applies migration 031 and reapplies it to verify idempotency.

The signed webhook duplicate-event recovery also verifies that a repeated provider event ID still belongs to the same Rewario payment transaction and event type before replaying or resuming processing.

## Flutterwave secondary provider foundation

Flutterwave is implemented as a separate server-side Standard Checkout adapter in `supabase/functions/_shared/payment-providers/flutterwave.ts`.

- Checkout initialization sends the original Rewario reference, verified customer email, NGN amount converted from integer kobo to a two-decimal major-unit string, and an HTTPS redirect URL.
- The hosted checkout link must use the exact `checkout.flutterwave.com` host and expected hosted-payment path.
- Server verification uses Flutterwave's `verify_by_reference` endpoint and normalizes the returned major-unit amount back to integer kobo.
- Exact reference, amount, NGN currency and customer email matching is required before any future funding orchestration.
- Webhook authentication verifies the current `flutterwave-signature` Base64 HMAC-SHA256 over the exact raw request body and supports the legacy `verif-hash` header for older v3 webhook configurations. A present but invalid HMAC is never downgraded to the legacy check.
- The public `supabase/functions/flutterwave-webhook/index.ts` receiver parses both v3 and current v4 event envelopes, deduplicates event IDs, looks up only Flutterwave-routed Rewario payments, re-verifies the transaction by the stored reference, and issues value only through the Flutterwave-specific atomic RPC.
- Required future Edge Function secrets are `FLUTTERWAVE_SECRET_KEY` and `FLUTTERWAVE_WEBHOOK_SECRET_HASH`.

Migration `032_flutterwave_nigeria_backup_seed.sql` registers Flutterwave and seeds card, bank transfer and USSD routes as disabled and non-primary. It does not displace Paystack, and it does not enable automatic failover. Existing Paystack payment references must always continue with Paystack; a new Flutterwave payment would require a separately assigned provider and a new payment reference.

The adapter, exact-match guards, v3/v4 event parser, and signature formats have dedicated regression tests. PostgreSQL seed tests verify that Flutterwave remains a disabled, non-primary backup.

### Provider-routing policy hardening

- Added `supabase/functions/_shared/payment-routing.ts` with a pure, tested provider-selection policy.
- An omitted provider always resolves to Paystack.
- Paystack checkout requires an enabled primary route.
- Flutterwave checkout requires an enabled non-primary route and explicit customer selection; it cannot silently become primary or act as automatic failover.
- Existing payment transactions retain their assigned provider on retries. A request that attempts to switch an existing payment is rejected.
- Payment recovery now also verifies the stored payment purpose is `gift_purchase`.

## Explicit Flutterwave checkout orchestration

The authenticated `create-payment` function now accepts an optional `provider` field limited to `paystack` or `flutterwave`. Omitting it keeps Paystack as the default. Selecting Flutterwave is explicit and succeeds only if the matching non-primary Nigeria/NGN payment-method route is enabled, the provider supports collections and its Edge secrets are configured. The function never switches an existing payment to another provider; a payment's provider and reference remain immutable.

- Required Flutterwave secrets: `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_WEBHOOK_SECRET_HASH`, and a real HTTPS `FLUTTERWAVE_REDIRECT_URL`.
- The safe hosted checkout URL is persisted and returned with `provider: "flutterwave"`.
- `verify-payment` reads the provider assigned to the payment, calls the matching provider adapter, applies exact server-side verification, and calls only that provider's atomic funding RPC.
- Paystack remains the default. Flutterwave routes seeded by migration 032 remain disabled until an operator explicitly enables them.

Official Flutterwave references: https://developer.flutterwave.com/api/transactions/verify-transaction-with-tx-ref and https://developer.flutterwave.com/docs/webhooks

## Flutterwave webhook and atomic funding

- Added `supabase/functions/flutterwave-webhook/index.ts`. It accepts both legacy v3 `event/data.tx_ref` payloads and current v4 `type/data.reference` payloads, but uses only their event identity and reference to locate a Rewario payment.
- It verifies the raw-body `flutterwave-signature` HMAC-SHA256 header; legacy `verif-hash` is supported only when the HMAC header is absent. Invalid HMAC never falls back.
- It deduplicates provider webhook event IDs, rejects event-ID reuse across a different payment or event type, and independently queries Flutterwave by the immutable stored reference. Webhook-supplied amount/status/email are not used to issue value.
- Only a server-verified successful NGN transaction with exact amount, reference and customer email can reach funding.
- Added migration `033_atomic_flutterwave_gift_funding.sql` with a separate service-role-only RPC. It checks that the payment is assigned to Flutterwave, and uses its own ledger/event idempotency keys. A Paystack payment cannot be funded through this RPC.
- Added isolated PostgreSQL tests for successful funding, read-only replay, cross-provider rejection and full rollback.
- Supabase local config disables gateway JWT verification for this signed public webhook only. The endpoint still authenticates the provider signature itself.

## Remaining work before Stage 9.5.31 can be closed

- Add integration-level tests for checkout creation, payment verification and webhook event replay using isolated provider/database fixtures.
- Reconcile provider registry/configuration seed requirements and production callback URL.
- Review all payment status and gift-link race conditions against the complete Supabase migration stack.
- Add integration-level webhook replay and provider checkout/verification tests against a full Supabase migration stack; never silently switch an in-progress Paystack payment.
- Complete the final security review before requesting approval to apply migrations or deploy.

Migration 030 and all Edge Function changes remain un-applied/un-deployed.
The provider-routing policy is covered by a dedicated Deno suite for default Paystack selection, explicit Flutterwave backup selection, primary/non-primary route enforcement, inactive-provider rejection, and immutable provider assignment on retries.


## Stage 9.5.32 — Secure paid-gift activation

Added:
- `supabase/migrations/034_secure_paid_gift_activation.sql`: service-role-only atomic activation RPC and encrypted credential outbox.
- `supabase/functions/_shared/gift-credentials.ts`: cryptographically random reveal PIN and separate redemption secret, context-bound HMAC-SHA256 hashes, and AES-256-GCM encrypted outbox payloads.
- `supabase/functions/_shared/gift-activation.ts`: idempotent activation orchestration that runs only after the provider-specific funding RPC succeeds.
- `supabase/functions/_shared/gift-credentials.test.ts`: tests for credential format, HMAC hashes, AES-GCM decryption, wrong-gift context, tampering and invalid key material.
- `tests/sql/034_secure_gift_activation_fixture.sql` and `tests/sql/034_secure_gift_activation_smoke.sql`: PostgreSQL tests for Paystack and Flutterwave funded gifts, activation, replay safety, unpaid-gift rejection and immutable encrypted payloads.
- `.github/workflows/secure-gift-activation-tests.yml`: isolated PostgreSQL 16 integration workflow.
- Payment verification and both provider webhooks now invoke secure activation after successful atomic funding.

Credential security:
- Reveal PINs are independently generated eight-digit values; redemption secrets are independently generated 20-character Crockford-style Base32 values.
- Database verification values are HMAC-SHA256 hashes using a dedicated pepper. The raw credentials are never stored in database columns.
- The delivery outbox stores only AES-256-GCM ciphertext, a random 96-bit nonce and a key-version label. The encryption key and hash pepper are Edge Function secrets.
- The activation RPC locks the gift and linked payment, confirms the payment is succeeded, verifies the provider-specific issuance ledger entry, replaces placeholder hashes, transitions `paid → activated`, and inserts the encrypted outbox row in one transaction.
- Repeated activation returns the original outbox row and cannot replace previously issued credentials.
- No raw credential is returned in the payment API response or written to audit metadata.

The outbox is queued but not yet delivered. The notification worker/provider adapters must be implemented before recipients or senders receive the credentials. Required Edge secrets are `GIFT_CREDENTIAL_HASH_PEPPER`, `GIFT_CREDENTIAL_ENCRYPTION_KEY` (Base64-encoded 32-byte key), and `GIFT_CREDENTIAL_ENCRYPTION_KEY_VERSION`. No secrets have been created or deployed.


## Stage 9.5.33 — Notification provider adapter foundation

Added provider adapters under `supabase/functions/_shared/notification-providers/`:

- **Termii SMS** — uses the current Connections SMS endpoint, validates E.164 destinations, and treats network/5xx uncertainty as a reconciliation case rather than an automatic resend.
- **Meta WhatsApp Cloud API** — sends approved template messages only; it does not expose free-form business-initiated sends. Graph API version is configured rather than embedded in deployment secrets. Network uncertainty is not automatically retried.
- **Resend email** — uses the transactional email API and its `Idempotency-Key` header. Retries must reuse the same key within Resend's documented 24-hour idempotency window.

Added regression tests for each provider adapter, request authentication, destinations, templates, idempotency and uncertain network outcomes.

Migration `035_notification_provider_foundation_seed.sql` registers Termii, Meta WhatsApp Cloud API and Resend for Nigeria, but all provider records and channel configurations are seeded disabled, test-mode and non-primary. It stores secret-reference names only; no credentials or sender IDs have been supplied or deployed.

Required future Edge secrets/configuration:
- Termii: `TERMII_API_KEY`, `TERMII_SENDER_ID`, `TERMII_FROM`, `TERMII_API_BASE_URL`.
- Meta WhatsApp: `META_WHATSAPP_ACCESS_TOKEN`, `META_WHATSAPP_PHONE_NUMBER_ID`, `META_GRAPH_API_VERSION`, plus an approved Rewario utility template.
- Resend: `RESEND_API_KEY`, `RESEND_FROM_EMAIL` on a verified sending domain.

Official API references:
- Termii Connections SMS: https://developer.termii.com/connections
- Meta WhatsApp Cloud API overview: https://developers.facebook.com/documentation/business-messaging/whatsapp/overview
- Meta template message endpoint: https://www.postman.com/meta/whatsapp-business-platform/request/o65u5m5/send-message-template-text
- Resend email API and idempotency: https://resend.com/features/email-api

No provider is activated, no credential delivery has been sent, and the secure gift credential outbox remains queued pending the delivery worker.


## Stage 9.5.34 — Secure credential delivery worker foundation

Added:
- `supabase/migrations/036_gift_credential_outbox_leases.sql`: exclusive `FOR UPDATE SKIP LOCKED` claims, two-minute leases, claim tokens, bounded attempts, retry backoff, expiry and provider message references.
- `supabase/functions/send-notification/index.ts`: internal worker authenticated by a dedicated high-entropy `x-rewario-worker-secret` header. It claims encrypted credential outbox rows, verifies the linked successful gift payment, decrypts credentials in memory, and sends them to the verified sender email through Resend.
- Worker completion is tied to the claim token. A stale worker cannot complete a row claimed by another worker.
- Resend retries reuse the same outbox idempotency key. The worker does not blindly retry uncertain Termii or Meta outcomes.
- The worker sends the reveal PIN and redemption secret to the sender, with instructions to share them separately with the recipient. Raw credentials are not written to database notification content, logs, or audit metadata.
- The worker refuses to send until the Resend provider is explicitly enabled for production and the production email route is enabled and primary.

The provider seed includes disabled production configurations as well as disabled test configurations. The operator must explicitly configure the provider registry, enable the production route, and set the required Edge secrets before delivery can occur.

Required additional Edge secret: `REWARIO_NOTIFICATION_WORKER_SECRET` (at least 32 high-entropy characters). Existing required secrets remain `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `GIFT_CREDENTIAL_HASH_PEPPER`, `GIFT_CREDENTIAL_ENCRYPTION_KEY`, and `GIFT_CREDENTIAL_ENCRYPTION_KEY_VERSION`.

This worker currently delivers credentials to the sender's verified email only. Recipient-facing gift notifications over SMS/WhatsApp/email, provider callbacks, delivery reconciliation and voice-call escalation remain subsequent work. No live messages have been sent.

The worker is implemented but no cron schedule has been installed. A trusted scheduler must POST `{"batch_size":5}` to the Edge Function with the `x-rewario-worker-secret` header after the production Resend route and Edge secrets are configured.


## Stage 9.5.35 — Recipient notification consent and queue

Added migration `037_gift_notification_consent_and_queue.sql`:

- Gift creation accepts `recipient_notification_consent`; it defaults to `false`. Setting it to `true` is valid only when at least one recipient contact is supplied.
- The sender attestation is recorded separately for each provided channel: recipient email, WhatsApp number and SMS number. The evidence records the attestation version, sender account and gift reference context.
- Consent records are linked to the gift and sender, and duplicate submissions are idempotent.
- After secure activation, Rewario creates one recipient-facing transactional notification job for each channel with a current, matching, granted consent.
- Jobs keep SMS and WhatsApp destinations separate. They contain only a template code, gift reference and optional sender display metadata. They do not contain the reveal PIN or redemption secret and do not require a recipient account.
- No recipient notification job is created when the sender has not explicitly attested consent. A changed contact value or withdrawn/expired consent does not qualify for new jobs.

The frontend must display a clear checkbox stating that the recipient has agreed to receive a one-time gift notification through every contact channel entered. Recipient-facing notification jobs are queued only; their delivery worker, channel templates, consent re-check at send time and opt-out handling remain subsequent work.
