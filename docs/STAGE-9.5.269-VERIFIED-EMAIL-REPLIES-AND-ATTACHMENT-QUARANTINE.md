# Stage 9.5.269 — verified email replies and attachment quarantine

## Sender authentication
- Each inbound message records a minimal sender-authentication status derived from the Resend's trusted receiving authentication object (computed by its receiving mail server, not copied from sender-controlled headers).
- A sender is marked authenticated only when DMARC passes and the reported header.from domain exactly aligns with the sender address domain.
- Missing or ambiguous evidence remains unknown; DMARC failure is recorded as failed.
- This is message-domain authentication, not proof of an individual Rewario account. Email account linking remains disabled.

## Attachment quarantine
- Inbound attachments are registered with provider attachment ID, filename, declared MIME type and size.
- Staff with support-management permission and an active conversation assignment can request quarantine.
- The server retrieves attachment metadata from Resend, checks the signed download URL uses HTTPS and the exact Resend CDN host, rejects redirects, enforces an 8 MiB cap and checks file signatures against PDF, JPEG, PNG or plain text.
- Accepted bytes are stored under randomised conversation/attachment paths in a private Storage bucket; SHA-256 is recorded.
- Files remain quarantined and inaccessible to browser roles. No preview, signed download URL, OCR, document parsing or customer delivery is provided.
- No malware scanner is configured in this release. Therefore files remain pending scan and are never marked clean or downloadable.

## Human-approved email replies
- Support-management permission and active conversation assignment are required; global Super Admin has global scope.
- The reply composer requires an explicit confirmation before submitting.
- Each reply is recorded with the approving staff member, exact recipient, subject, body, RFC In-Reply-To and References headers, idempotency key and append-only audit events.
- The sender address must exactly match the support inbox address, and the original email Message-ID must be present.
- Resend's Idempotency-Key is reused for retry safety. Sent replies are added to the unified communications thread.
- The endpoint sends plain text only. It does not attach quarantined files or send HTML.
- No automated, scheduled, AI-triggered or background replies are enabled.

## Activation requirements
- `RESEND_RECEIVING_API_KEY` with receiving-email read access, plus `RESEND_SENDING_API_KEY` restricted to the verified support domain.
- `RESEND_SUPPORT_FROM_EMAIL` exactly matching the inbound support inbox address.
- Optional `RESEND_SUPPORT_FROM_NAME`.
- Existing `RESEND_WEBHOOK_SECRET`, Supabase URL and service-role key for inbound webhooks.
- A verified sending domain in Resend and a configured `email.received` webhook.
- A malware-scanning service must be integrated before quarantined files can ever be released for staff download or processing.

## Release boundary
The migration and functions are added to the PR branch only. No production migration, Storage bucket, provider secret, outbound email send or webhook deployment has been performed.
