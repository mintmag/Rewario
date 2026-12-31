# Rewario Stage 9.5.37 — Provider delivery-status callbacks

## Scope

This stage adds authenticated delivery-status callbacks for the recipient
`gift_received` notification stream. It reuses the existing
`notification_attempts` and `notification_delivery_events` tables. It does
not create a second notification ledger, activate providers, register remote
webhooks, deploy Edge Functions, or send messages.

## Callback endpoint

Deploy the Edge Function only after the provider credentials and webhook
settings have been deliberately configured:

- Termii: `/functions/v1/recipient-notification-provider-webhooks/termii`
- Meta WhatsApp: `/functions/v1/recipient-notification-provider-webhooks/meta`
- Resend: `/functions/v1/recipient-notification-provider-webhooks/resend`

Supabase JWT verification is disabled for this function because provider
callbacks authenticate using their own cryptographic signatures. The handler
does not accept a caller-supplied service-role key.

## Authentication secrets

Configure these as Edge Function secrets only when the corresponding provider
is intentionally enabled:

| Provider | Required secret | Verification |
|---|---|---|
| Termii | `TERMII_API_KEY` | HMAC-SHA512 over the exact raw request body; `X-Termii-Signature` hex digest |
| Meta WhatsApp | `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` | GET subscription challenge; POST `X-Hub-Signature-256` HMAC-SHA256 |
| Resend | `RESEND_WEBHOOK_SECRET` | Svix `svix-id`, `svix-timestamp`, and `svix-signature`; HMAC-SHA256 and five-minute timestamp tolerance |

The Meta WhatsApp sending access token is not used to authenticate callbacks.
Do not place any of these values in database configuration, source files, or
client applications.

## Event handling

- Provider-specific status names are normalized to `sent`, `delivered`,
  `read`, `failed`, `undelivered`, or `expired`.
- Message IDs must resolve to exactly one attempt for the same provider.
- The callback RPC accepts only the intended provider/channel combination and
  `gift_received` transactional jobs.
- Provider event IDs are unique per provider; repeated callbacks are
  idempotent.
- Delivery progression is monotonic: `accepted -> sent -> delivered -> read`.
  A later failure callback cannot downgrade a delivered/read state.
- Callback metadata is deliberately allow-listed. Raw provider payloads,
  recipient addresses, message bodies, PINs, secrets, and tokens are not stored.
- A provider callback does not trigger a resend. A failure event records a
  terminal delivery failure for the affected attempt/job; retry policy remains
  separate and must never infer that an uncertain provider outcome is safe to
  resend.

## Operational safeguards

- Request bodies are capped at 256 KiB.
- Signature verification uses the raw body before JSON parsing.
- Resend timestamps outside a five-minute tolerance are rejected.
- Invalid signatures receive a generic unauthorized response.
- No raw request bodies, phone numbers, email addresses, rendered messages,
  signatures, or secrets are logged.
- The Edge Function returns a retryable server response when persistence
  fails, allowing the provider to redeliver the callback.
- The callback RPC is executable only by `service_role`.

## Verification

The Stage 9.5.37 SQL test verifies callback matching, duplicate-event
idempotency, delivered/read progression, stale failure suppression, wrong
provider rejection, sensitive metadata exclusion, and RPC privilege boundaries.
The CI workflow applies migration 042 twice to verify idempotency before
running the callback integration test.

## Not yet performed

No production Supabase migration has been applied. No Edge Function has been
deployed. No provider webhook has been registered. No callback secrets have
been added, and no provider has been activated.
