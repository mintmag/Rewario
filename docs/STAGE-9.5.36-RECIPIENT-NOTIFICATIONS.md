# Stage 9.5.36 — Recipient notification delivery

## Scope

This stage adds the controlled delivery path for the one-time transactional
"gift received" notices created by migration 037. It is deliberately separate
from `send-notification`, which delivers the sender's encrypted gift
credentials. Recipient messages never contain the reveal PIN, redemption
secret, credential ciphertext, or credential-bearing links.

## Database migration order

Apply only through the project's reviewed migration process, in this order:

1. `038_recipient_notification_delivery_controls.sql`
2. `039_recipient_notification_optout_tokens.sql`
3. `040_recipient_notification_provider_routing.sql`
4. `041_single_primary_notification_route.sql`

The repository CI runs these migrations against an isolated PostgreSQL
instance, repeats them to check idempotency, and executes integration tests.
They have **not** been applied to the live Supabase project by this work.

## Consent and opt-out

Migration 037 stores a sender attestation that the recipient agreed to receive
a one-time transactional message at each supplied contact. It is an attestation
by the sender, not independent proof that Rewario obtained consent directly
from the recipient.

The recipient opt-out page does not require a Rewario account. The link carries
a random 256-bit token in the URL fragment, so the token is not sent in the
initial HTTP GET or normal access logs. Opening the page does not change
consent. The recipient must press **Stop these notifications**, which submits
a POST. Only a SHA-256 token hash is stored; the token is one-use and expires
no later than the queued job's expiry (maximum seven days).

A successful opt-out suppresses that contact/channel for transactional
notifications, withdraws matching consent rows, and cancels matching queued
or processing jobs. The suppression ledger stores a SHA-256 contact hash,
not the raw address or phone number. This is pseudonymisation for lookup, not
anonymisation; the original contact remains in the notification job and
consent records under their existing access controls.

## Worker controls

`send-recipient-notification` is an internal POST-only worker. It requires:

- `x-rewario-worker-secret` matching
  `REWARIO_RECIPIENT_NOTIFICATION_WORKER_SECRET`;
- `REWARIO_RECIPIENT_NOTIFICATION_ENABLED=true`;
- a valid Supabase service-role environment;
- an active, production-mode provider and one primary route for the job's
  exact country and channel;
- valid current gift state, matching recipient contact, unexpired consent,
  no suppression, and the current claim token immediately before send.

The worker claims jobs with PostgreSQL `FOR UPDATE SKIP LOCKED`, leases them
with a claim token, records an attempt before calling the provider, and
completes the job only with the matching token. Retryable failures use bounded
exponential backoff. Uncertain provider outcomes are terminal rather than
automatically resent. Expired leases with no recorded provider attempt may be
reclaimed; leases with an unresolved attempt are failed closed to prevent
duplicate sends. A recorded provider acceptance is reconciled to `sent`.
The `sent` state means provider acceptance, not confirmed handset or inbox
delivery; delivery/read states require provider status callbacks, which are
not part of this stage. There is no silent provider failover.

## Provider routing and required configuration

All provider seeds remain disabled. A route must be explicitly activated in
the database for production, with the provider itself active and
`is_test_mode=false`. Migration 041 prevents multiple primary routes for the
same country/channel/environment.

| Channel | Primary provider | Edge Function secrets | Additional configuration |
|---|---|---|---|
| SMS | Termii | `TERMII_API_KEY`, `TERMII_SENDER_ID`, `TERMII_FROM` | `from_secret_name=TERMII_FROM`; HTTPS Termii API URL |
| WhatsApp | Meta Cloud API | `META_WHATSAPP_ACCESS_TOKEN`, `META_WHATSAPP_PHONE_NUMBER_ID`, `META_GRAPH_API_VERSION` | An approved template name, language code, and `template_approved=true` |
| Email | Resend | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Resend production route enabled |

The approved WhatsApp template must accept exactly three body parameters in
this order: recipient display name, gift reference, and the one-time opt-out
URL. The worker also requires `REWARIO_PUBLIC_URL` for the Rewario home link
and `REWARIO_RECIPIENT_NOTIFICATION_WORKER_SECRET` for internal invocation.
Supabase supplies `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to deployed
Edge Functions. Secrets must be configured in the Supabase Edge Function
secret store, never in SQL, repository files, or provider configuration JSON.

## Not enabled by this stage

- No provider has been activated.
- No provider credentials have been deployed.
- No Edge Function has been deployed.
- No cron, scheduler, or automatic worker invocation has been configured.
- No recipient SMS, WhatsApp message, or email has been sent.
- No live database migration has been applied.

A separate reviewed deployment and activation step is required before any
real recipient communication can occur.
