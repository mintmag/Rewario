# Stage 9.5.217 — Recipient Portrait Moderation and Approval Centre

## Delivered
- Added a permission-gated admin queue for ready recipient portraits.
- Added independent approval/rejection through a service-role-only database RPC.
- The uploader cannot approve their own portrait.
- Decisions require a reason code and reviewer note; the database locks the media row and records an append-only decision event in the same transaction.
- Rejection detaches the portrait from active card attachments and restricts its media record.
- Approval does **not** make the object public or grant a signed URL. A separate audited access workflow is required.
- Queue responses never disclose storage bucket/path or image URLs.

## Release boundary
Migration 096 and the Edge Function are committed as code only. Do not apply the migration, deploy the function, provision storage, or enable the permission until the full code-first sequence and release checks are complete. Customer composers remain local-preview-only until upload and recipient rendering are deliberately connected.
