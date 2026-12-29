# Stage 9.5.272 — Unified Customer Communication Consent Governance

## Scope
Adds a private preference ledger keyed independently by channel (email, SMS, WhatsApp) and purpose (support, marketing). Every preference event records its source, timestamp, actor where applicable and bounded evidence reference. Existing WhatsApp support preferences are backfilled.

Signed WhatsApp STOP/START commands now write to the unified ledger. The WhatsApp support reply endpoint reads it. The human-approved Resend email support reply endpoint checks the matching email/support preference and fails closed when the preference cannot be read or is opted out.

## Consent boundaries
- A support opt-out applies only to support replies on that channel.
- Marketing consent is a separate purpose; it is never inferred from account creation, support conversations or support opt-in.
- SMS has schema support for Termii, Twilio, MessageBird and Vonage identifiers, but no SMS command ingestion or new SMS sending path is activated in this stage.
- No marketing send path is introduced.
- Gift delivery notices, receipts, payment/security notices and OTPs remain outside this support/marketing ledger. Existing transactional delivery and authentication flows are not changed.
- Email STOP text is not inferred from ordinary email content. An explicit email preference event must come from a future verified preference centre or trusted provider webhook.
- Browser roles have no direct access to preference state or its evidence ledger.

## Activation boundary
The migration and code are branch-only. No production database migration, Edge Function deployment, provider configuration, email/SMS/WhatsApp send, PR merge or production deployment is performed.
