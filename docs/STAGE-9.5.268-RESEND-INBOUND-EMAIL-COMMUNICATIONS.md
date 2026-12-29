# Stage 9.5.268 — Resend inbound email communications

## Delivered

- Added a Resend `email.received` webhook endpoint that validates Svix HMAC signatures against the exact raw request body before parsing.
- Rejects stale webhook timestamps, malformed signatures, oversized webhook bodies and oversized retrieved email payloads.
- Retrieves the received email body through Resend's receiving-email API using a server-side API key.
- Normalises the sender address, subject, bounded plain-text content and RFC Message-ID / In-Reply-To / References headers.
- Uses the first RFC References identifier, then In-Reply-To, then Message-ID as the email thread key.
- Stores only bounded attachment metadata (filename, content type, disposition and content ID); it does not download attachment bytes or retain provider download URLs.
- Uses Resend email IDs and Svix event IDs for idempotent persistence.
- Extends the private communications schema to group email messages into per-sender, per-inbox threads while preserving the WhatsApp default conversation key.
- Displays attachment filenames in the staff communications thread. Message bodies continue to render as text, not executable HTML.
- Keeps inbound email sender addresses unverified. No account linking is performed from the From header or display name.

## Required secrets for later activation

- `RESEND_WEBHOOK_SECRET` — Resend webhook signing secret (whsec_...).
- `RESEND_API_KEY` — Resend API key with receiving-email read access.
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Configure a Resend webhook for the `email.received` event and point it to the deployed `resend-inbound-webhook` Edge Function only after the function and migration have been deployed and the secrets have been added.

## Deliberate boundaries

- Email sender addresses are contact metadata, not proof of Rewario account ownership. Email account matching remains disabled.
- No outbound email replies are sent. Human-approved reply and threading support will be a separate stage.
- No attachment downloads, OCR, malware scanning or external link fetching are performed.
- Email HTML is reduced to bounded plain text before storage; no HTML is rendered in the staff inbox.
- This migration is added to the PR branch only. It has not been applied to production.
- The webhook is not deployed or configured in Resend. No provider secrets have been added.
- The existing WhatsApp webhook now targets the updated conversation uniqueness key and continues to use the default WhatsApp thread key.

## Validation

Shared Deno tests cover Svix signature verification, timestamp freshness, body tampering, sender normalisation, thread headers and metadata-only attachments. Architecture tests assert signature-before-parse ordering, no automatic account linking, private schema boundaries and deduplication. Full migration bootstrap and deployment status remain subject to CI results.
