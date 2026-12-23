# Stage 9.5.215 — Recipient Portrait Security and Storage Foundation

## Implemented in this stage

- Extended the media schema in migration 095 to represent image assets, recipient-portrait purpose and attachment role, plus image sanitisation and portrait-derivative processing jobs.
- Added server-side binary signature and dimension inspection for JPEG, PNG and WebP.
- Added `supabase/functions/upload-recipient-portrait/index.ts`: authenticated create/complete upload-session flow, sender ownership checks for draft digital gifts and unpaid physical-card orders, a dedicated private bucket, hashed confirmation tokens, exact byte-size checks, MIME/signature verification, and a queued sanitisation job.
- Added a Deno-compatible, pure-TypeScript ImageScript-based sanitisation module pinned to `@matmen/imagescript@4.4.2`, plus the internal `process-recipient-portrait` worker.
- The worker rejects animated or malformed images, decodes with a 16-megapixel ceiling, applies image orientation, re-encodes to metadata-free WebP, creates a bounded 2,400-pixel derivative, verifies its checksum, and keeps the result private pending moderation.
- Added an atomic service-role-only database job-claim function. The worker processes one job per invocation to limit memory pressure and concurrent claims.
- Added worker and sanitizer tests and included the new entry point/tests in shared CI.
- Enforced an 8 MiB upload ceiling, minimum 320 × 320 dimensions, maximum 12,000 px per edge and 40-megapixel decoded-pixel ceiling.
- The validator rejects MIME/signature mismatches and unsupported image encodings.

## Security boundary

This is a foundation, not an enabled customer feature. The current UI remains local-preview-only and is not yet connected to the endpoint. Migration 095 has not been applied and the Edge Function has not been deployed; therefore no bucket has been created by this code and no image is exposed to recipients, print staff or admins. Even after deployment, the endpoint queues images for sanitisation and does not make them renderable.

The worker re-encodes a static image into a fresh WebP derivative with an empty metadata payload, so source EXIF/XMP metadata is not carried into the derivative. The original remains private in quarantine for moderation/audit retention. Sanitisation does not equal content moderation: the derivative remains `moderation_status = pending`, and no recipient, card-rendering or print access is granted. A separate moderation decision and short-lived authorised access workflow are still required.

## Next implementation

1. Connect the customer composers to the authenticated upload-session endpoint after the draft-creation flow supplies a stable gift/order ID.
2. Add a moderation decision workflow with staff RBAC, maker-checker controls and immutable audit events.
3. Add retention, deletion, abandoned-upload cleanup and operational access audit for both quarantine originals and derivatives.
4. Add authorised short-lived sender/recipient preview access only after moderation is approved.
5. Integrate the digital card renderer and physical print proof/approval workflow.
6. Add corporate campaign bulk-photo permission and audit workflow.

No migration was executed and no production service was activated.
