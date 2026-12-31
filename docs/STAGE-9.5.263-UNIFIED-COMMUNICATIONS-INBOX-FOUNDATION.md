# Stage 9.5.263 — Unified Communications Inbox Foundation

## Delivered in this stage
- Added private conversation, message and provider-event tables for email and WhatsApp.
- Added provider-scoped unique keys to prevent duplicate conversations and duplicate inbound messages.
- Added strict channel/provider/direction/type checks and bounded message content.
- Enabled RLS and revoked all direct table access from anon/authenticated browser roles. Trusted Edge Functions use the service role only after provider signature verification and scope checks.
- Added a bounded Meta WhatsApp inbound text normalizer and regression tests.

## Deliberate limits
- The inbound normalizer currently accepts text messages only. Media payloads are not downloaded or exposed.
- Provider contact names and phone numbers are unverified metadata, not proof of a Rewario account identity. Account linking must use a separate verified process.
- This stage does not yet expose a staff inbox UI or a public webhook endpoint. Those follow only after signature verification and idempotent persistence are wired.
- Email inbound webhook integration remains a separate provider-specific task; existing Resend transactional sending is not an inbound mailbox.
- No database migration has been applied to production, no provider secrets have been added, and no live channel has been activated.


## Signed inbound WhatsApp endpoint (Stage 9.5.264)
- Added `supabase/functions/whatsapp-inbound-webhook/index.ts`.
- GET subscription verification requires the configured Meta verify token.
- POST requests are size-bounded and must pass Meta's HMAC-SHA256 signature check against the raw request body before JSON parsing.
- The endpoint persists normalised text messages into the private conversation/message tables and deduplicates by provider message ID.
- Required Edge Function secrets: `META_APP_SECRET`, `META_WHATSAPP_VERIFY_TOKEN`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`.
- Media, outbound replies, account linking and staff UI are not included yet.
- No webhook has been deployed or configured in Meta, and no migration has been applied.
