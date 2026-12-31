# Stage 9.5.219 — Approved Portrait Access and Card Rendering Foundation

## Implemented

- Added a pure access policy for digital gift previews/renders and physical card previews/print proofs.
- Added the internal `issue-recipient-portrait-render-access` Edge Function. It is not a customer endpoint and accepts no customer JWT as worker authority.
- The endpoint requires the dedicated `RECIPIENT_PORTRAIT_RENDERER_SECRET` through the `x-rewario-portrait-renderer` header, applies persistent rate limiting and validates a strict request shape.
- It verifies the active `recipient_portrait` attachment, context metadata, uploader/owner relationship and the current gift/order record.
- A portrait is eligible only when its asset purpose is `recipient_portrait`, processing is `ready`, moderation is `approved`, privacy is `private`, MIME type is `image/webp`, sanitisation state is `complete`, and the object remains in the private portrait bucket.
- Digital preview is limited to a sender-owned draft. Digital rendering is limited to paid/activated lifecycle states.
- Physical card preview is limited to an unpaid draft that includes a physical card. Physical print proof is limited to paid orders in supported fulfilment/design stages.
- The endpoint issues a signed URL with a fixed 45-second lifetime (never over 60 seconds) only to the trusted internal worker. It does not return storage paths or bucket identity.
- Added migration 097 for a private, append-only access-decision audit. The audit records issued/blocked/failed decisions, worker identity, context, purpose, reason code and URL expiry, but never stores the signed URL or object path.
- Added a SQL smoke test, pure policy tests and endpoint/migration regression assertions. Updated the full bootstrap expected migration count to 97 and production smoke checks.

## Security boundaries

- Approved images remain private in Supabase Storage.
- The endpoint is not configured for public JWT-free customer use; it is configured for a dedicated high-entropy worker secret and must not be called from browser code.
- The worker secret is not committed and has not been configured in hosted Supabase.
- No signed URL is returned to a customer browser, admin queue or general-purpose API.
- Pending, rejected, unprocessed, non-private, detached, wrong-owner, wrong-context, cancelled/refunded or otherwise ineligible records fail closed.
- Access audit rows are insert-only for service_role and protected against update/delete by a database trigger.

## Not yet implemented

- The actual digital card renderer consuming the worker response and compositing the portrait into the selected card design.
- The physical print-proof generator, proof approval/revision workflow and print-dispatch handoff.
- A production worker deployment, secret provisioning, scheduler/queue trigger or hosted migration.
- Customer-visible portrait rendering. The photo remains unavailable in the customer experience until those separate rendering and proof stages are completed.

## Deployment status

Migration 097 and the new Edge Function are code-only. No hosted Supabase migration, bucket change, Edge Function deployment, worker secret or production print operation has been performed. CI has been updated but must run before this stage can be called verified.
