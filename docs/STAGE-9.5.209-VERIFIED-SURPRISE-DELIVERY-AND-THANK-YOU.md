# Stage 9.5.209 — Verified Surprise delivery and guest Thank You

## Purpose

Implement the operational layer that was previously only designed in Stage 9.5.105. Existing Rewario delivery pages and tables provide order fulfilment, parcels, tracking, delivery attempts and proof-of-delivery records. The existing `admin/delivery/` page is read-only, and `supabase/functions/process-delivery/` is an explicitly unavailable boundary. This stage adds provider/agent/job identities, secure recipient delivery OTP challenges, a notification outbox and one private guest Thank You response per Surprise.

## Lifecycle

1. Operations creates a delivery job for a packed parcel and assigns an approved provider and approved agent.
2. Agent accepts the assignment.
3. At physical handover of the parcel to the agent, custody is recorded. This is not customer delivery.
4. Agent starts transit and marks the parcel out for delivery. At that point, Rewario issues a ten-minute recipient OTP challenge and queues SMS and WhatsApp notifications; email is queued when an email address exists. A fresh code can be reissued while the job remains out for delivery, invalidating the previous code.
5. Only after the recipient physically receives the parcel does the agent request/enter the OTP.
6. A server-side verification action validates the assigned agent, current job state, challenge expiry, attempt limit and OTP hash. A successful verification creates proof of delivery, advances the parcel and fulfilment, and activates the associated Thank You access.
7. The card proof now carries a private guest Thank You URL on the reverse. The access reference is unique to the Surprise and its HMAC-derived bearer token is stored only as a hash. The link remains inactive until OTP-verified delivery. A scannable QR graphic and the final card insert layout remain outstanding.
8. The guest page opens without account creation. The first successful open starts a seven-day response window. The recipient may combine a text note (500 characters maximum), a voice recording (30 seconds maximum) and a video recording (30 seconds maximum) in one response.
9. Voice/video files are uploaded to a private Storage bucket using a guest bearer token, MIME allowlisting, file-signature checks and bounded file sizes. The browser recorder stops at 30 seconds and the server validates the submitted duration metadata; independent media-container duration inspection remains a production hardening item.
10. A private notification outbox record and an in-app notification for the sender are committed atomically with the response. The authenticated sender view checks order ownership and issues ten-minute signed URLs for private voice/video playback. External email/push notification delivery and retry scheduling remain outstanding; recipient contact details are never disclosed to the sender through this feature.

## Security invariants

- A parcel scan is a lookup, never an authentication credential.
- Provider and agent approval are mandatory before dispatch assignment.
- Agent permissions are separate from admin `manage_delivery`.
- Agent access is limited to jobs assigned to the authenticated agent.
- OTP values are never returned to agent-facing APIs or stored in plaintext.
- OTP attempts are bounded and challenges expire; a new challenge invalidates the old one.
- Delivery state and proof are changed only by trusted Edge Functions after server verification.
- Job events are append-only; duplicate requests require idempotency keys.
- Guest Thank You access uses a stable HMAC-derived bearer token; only its SHA-256 hash is stored. The signing secret must remain server-side as `SURPRISE_THANK_YOU_TOKEN_SECRET`.
- Thank You media object references remain private; no public bucket URLs.
- A single unique response row prevents multiple Thank You submissions for one Surprise.
- Failed, cancelled, returned or disputed delivery must not activate Thank You access.

## Data foundation in this commit

- Courier/provider and rider identity records, including approval and dispatch eligibility.
- Parcel-bound delivery job assignments and immutable job events.
- Recipient OTP challenge and per-channel notification outbox.
- One Thank You access record, one combined text/voice/video response record and one private sender-notification outbox record per Surprise.
- Separate `delivery_agent` role and `perform_delivery_job` permission.
- RLS enabled and direct client access revoked for all secret/operational tables.

## Remaining application work

The migration, printed guest link, guest page, one-response text/voice/video submission, private media upload, atomic sender inbox notification and authenticated sender view are implemented on the feature branch. The QR graphic/card insert design, independent media-duration inspection, external email/push notification worker, provider/agent approval administration, scheduled notification retries and end-to-end tests remain release gates. Configure `SURPRISE_THANK_YOU_TOKEN_SECRET` (at least 32 bytes) in Supabase Edge Function secrets before generating physical-card proofs. Keep the migration and functions off production until clean-bootstrap and all feature tests pass. Do not apply this migration to production until application files, clean-bootstrap tests, authorization tests, notification-provider configuration and migration review pass.

## Operational launch gate

Only approved and appropriately licensed courier providers may be enabled for dispatch. A delivery-agent account is not automatically approved by registration. Confirm the relevant NIPOST/CLRD operating category and contracting model before live dispatch.
