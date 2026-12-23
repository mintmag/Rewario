# Stage 9.5.215 — Recipient Portrait Security and Storage Foundation

## Implemented in this stage

- Extended the media schema in migration 095 to represent image assets, recipient-portrait purpose and attachment role, plus image sanitisation and portrait-derivative processing jobs.
- Added server-side binary signature and dimension inspection for JPEG, PNG and WebP.
- Added `supabase/functions/upload-recipient-portrait/index.ts`: authenticated create/complete upload-session flow, sender ownership checks for draft digital gifts and unpaid physical-card orders, a dedicated private bucket, hashed confirmation tokens, exact byte-size checks, MIME/signature verification, and a queued sanitisation job.
- Enforced an 8 MiB upload ceiling, minimum 320 × 320 dimensions, maximum 12,000 px per edge and 40-megapixel decoded-pixel ceiling.
- The validator rejects MIME/signature mismatches and unsupported image encodings.

## Security boundary

This is a foundation, not an enabled customer feature. The current UI remains local-preview-only and is not yet connected to the endpoint. Migration 095 has not been applied and the Edge Function has not been deployed; therefore no bucket has been created by this code and no image is exposed to recipients, print staff or admins. Even after deployment, the endpoint queues images for sanitisation and does not make them renderable.

The validator intentionally does not claim to strip EXIF or safely re-encode an image. A trusted image-processing worker must decode and re-encode the source, remove metadata, create bounded derivatives, and mark the media approved before any rendering path can issue a short-lived signed URL. Until that worker and its tests exist, uploaded portraits must remain quarantined and unavailable.

## Next implementation

1. Connect the customer composers to the authenticated upload-session endpoint after the draft-creation flow supplies a stable gift/order ID.
2. Implement and test the image sanitisation worker: decode/re-encode, strip EXIF and other metadata, reject animated or malformed images, and generate bounded derivatives.
3. Add retention, deletion, abandoned-upload cleanup and operational access audit.
4. Add authorised short-lived recipient preview access only after media status is approved.
5. Integrate the digital card renderer and physical print proof/approval workflow.
6. Add corporate campaign bulk-photo permission and audit workflow.

No migration was executed and no production service was activated.
