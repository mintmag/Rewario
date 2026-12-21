# Stage 9.5.149 — Direct voice/video attachment and private object storage

## Product correction

This stage supersedes the download-first instructions introduced in Stage 9.5.140. Rewario voice notes and videos must work like familiar messaging apps: record directly or choose an existing media file, preview it, and attach it to the gift without first downloading it to the device.

## Implemented in the development branch

- Replaced the download-first customer instructions and removed the download control from the digital Gift composer.
- Added direct microphone/camera recording and device gallery/file selection for supported audio and video formats.
- Kept local preview and discard controls. The capture is attached only after the sender saves the gift draft.
- Added an explicit sharing-permission confirmation.
- Added a retry action if the gift draft saves but media upload/attachment fails.
- Added authenticated `upload-gift-media` Edge Function create/complete actions.
- The function verifies the signed-in sender owns the target draft gift, validates MIME type and size, creates a private Storage bucket if it does not exist, issues a short-lived signed upload token, records a hashed upload-session confirmation token, verifies the uploaded object and attaches the media to the gift.
- The browser uploads the binary directly to private Supabase Storage using the short-lived signed upload token. The binary is not sent as a PostgreSQL field or stored in a database blob.
- PostgreSQL uses the existing Stage 9.8.10 tables: `media_assets`, `media_upload_sessions` and `media_attachments`. These hold metadata, ownership, consent, object references, upload lifecycle and gift attachment relationships only.
- Audio and video limits are distinct: 25 MB for audio and 100 MB for video. The private bucket also applies a 100 MB maximum and an explicit MIME allowlist.
- Updated the master architecture register and the permanent public-copy standard so download-first handling is no longer an approved Rewario pattern.

## Important remaining work

- Stage 9.5.150 adds recipient-authorised in-gift playback after successful reveal, using a short-lived reveal session and expiring signed playback URLs. See the follow-on stage record for the exact boundary.
- Add robust media inspection/scanning, transcoding/compression, retention scheduling, orphan cleanup and deletion controls before production release. Playback access events are now recorded.
- Extend the same upload/attachment/playback capability to physical Surprises and corporate gifting without merging their separate order and permission models.
- A recipient playback URL must never be public or permanent. Access is checked against the gift reveal session and active media attachment relationship.

## Release and migration boundary

- No live Supabase migration, Edge Function deployment, production bucket creation, production deployment or PR merge was performed.
- No payment, messaging, AI or external media provider was activated.
- The existing migration 010 already defines the metadata/session/attachment tables. The current project still requires its planned migration bootstrap before these server functions can run against the new Rewario database.
- No audio or video binary is stored in PostgreSQL.

## Verification status

This is a code-first implementation stage. GitHub Actions must validate the new Edge Function and browser modules. Passing code checks do not mean the Supabase project has been migrated or the feature is live.
