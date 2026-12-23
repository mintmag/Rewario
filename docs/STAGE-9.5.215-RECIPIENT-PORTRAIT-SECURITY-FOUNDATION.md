# Stage 9.5.215 — Recipient Portrait Security and Storage Foundation

## Implemented in this stage

- Extended the media schema in migration 095 to represent image assets, recipient-portrait purpose and attachment role, plus image sanitisation and portrait-derivative processing jobs.
- Added server-side binary signature and dimension inspection for JPEG, PNG and WebP.
- Enforced an 8 MiB upload ceiling, minimum 320 × 320 dimensions, maximum 12,000 px per edge and 40-megapixel decoded-pixel ceiling.
- The validator rejects MIME/signature mismatches and unsupported image encodings.

## Security boundary

This is a foundation, not an enabled upload feature. The current UI remains local-preview-only. Migration 095 has not been applied. No bucket has been created or made public, and no image is exposed to recipients, print staff or admins.

The validator intentionally does not claim to strip EXIF or safely re-encode an image. A trusted image-processing worker must decode and re-encode the source, remove metadata, create bounded derivatives, and mark the media approved before any rendering path can issue a short-lived signed URL. Until that worker and its tests exist, uploaded portraits must remain quarantined and unavailable.

## Next implementation

1. Authenticated upload-session endpoint bound to sender-owned draft gifts and surprise orders.
2. Private bucket policy and upload quotas, with server-generated object paths.
3. Quarantine verification and sanitisation worker; reject malformed, animated or decompression-bomb files.
4. Consent-version recording, deletion and abandoned-upload cleanup.
5. Digital card renderer integration and physical print proof/approval workflow.
6. Corporate campaign bulk-photo permission and audit workflow.

No migration was executed and no production service was activated.
