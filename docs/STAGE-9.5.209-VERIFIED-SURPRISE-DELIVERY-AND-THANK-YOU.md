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
7. Recipient scans the unique QR/access token printed inside the physical card's Thank You insert. Guest access is allowed.
8. The seven-day Thank You response window begins on the recipient's first successful access. One consolidated response may contain text (500 characters maximum), voice (30 seconds maximum) and video (30 seconds maximum) together.
9. Sender notification and private media access are separate authenticated actions; recipient contact details are never disclosed to the sender through this feature.

## Security invariants

- A parcel scan is a lookup, never an authentication credential.
- Provider and agent approval are mandatory before dispatch assignment.
- Agent permissions are separate from admin `manage_delivery`.
- Agent access is limited to jobs assigned to the authenticated agent.
- OTP values are never returned to agent-facing APIs or stored in plaintext.
- OTP attempts are bounded and challenges expire; a new challenge invalidates the old one.
- Delivery state and proof are changed only by trusted Edge Functions after server verification.
- Job events are append-only; duplicate requests require idempotency keys.
- Guest Thank You tokens are random bearer secrets stored only as hashes.
- Thank You media object references remain private; no public bucket URLs.
- A single unique response row prevents multiple Thank You submissions for one Surprise.
- Failed, cancelled, returned or disputed delivery must not activate Thank You access.

## Data foundation in this commit

- Courier/provider and rider identity records, including approval and dispatch eligibility.
- Parcel-bound delivery job assignments and immutable job events.
- Recipient OTP challenge and per-channel notification outbox.
- One Thank You access record and one combined response record per Surprise.
- Separate `delivery_agent` role and `perform_delivery_job` permission.
- RLS enabled and direct client access revoked for all secret/operational tables.

## Remaining application work

The migration is only the data foundation. The QR print-artifact integration, guest Thank You page, sender notification/media access, provider/agent approval administration, scheduled notification retries and end-to-end tests must be implemented and tested before this stage is considered complete. Do not apply this migration to production until application files, clean-bootstrap tests, authorization tests, notification-provider configuration and migration review pass.

## Operational launch gate

Only approved and appropriately licensed courier providers may be enabled for dispatch. A delivery-agent account is not automatically approved by registration. Confirm the relevant NIPOST/CLRD operating category and contracting model before live dispatch.
