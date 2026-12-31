# Stage 9.5.149 — Shared media storage lifecycle foundation

## Scope

This stage strengthens the shared Rewario media-storage lifecycle without activating production infrastructure.

## Delivered

- Incomplete gift-media uploads receive an expiry timestamp at creation.
- A private, internal-only cleanup Edge Function processes expired, incomplete uploads in bounded batches.
- Cleanup refuses to remove an asset with an active attachment.
- Cleanup only targets the dedicated Rewario gift-media private bucket and server-generated storage paths.
- The worker requires a high-entropy `MEDIA_CLEANUP_SECRET` supplied in the `x-rewario-media-cleanup` header and fails closed when it is missing or incorrect.
- Database records are marked deleted after storage removal; the actual media binary is removed from object storage, not stored in PostgreSQL.
- The worker does not delete completed gift recordings, active attachments, paid gift records, or media without an explicit expiry.

## Operational boundary

The cleanup function is not scheduled or deployed by this stage. A production secret, scheduler, monitoring and retention approval must be configured before activation. No production Supabase migration, Edge Function deployment, secret write or scheduler activation was performed.

## Next shared-media work

- Extend the same recording and attachment experience to Physical Surprises and corporate gifting using their existing context types and authorisation rules.
- Add customer-visible remove/replace controls before final submission.
- Add approved retention policies for completed media, including gift lifecycle and legal/support hold rules.
- Add media processing, transcoding and delivery optimisation only after capacity and cost controls are defined.

## Acceptance boundaries

- No mandatory download before attachment.
- Actual media files remain in private object storage.
- PostgreSQL stores metadata, access state and storage references only.
- Recipient playback remains inline through short-lived signed URLs after reveal authorisation.
- Cleanup is limited to expired incomplete uploads and cannot delete active attachments.
