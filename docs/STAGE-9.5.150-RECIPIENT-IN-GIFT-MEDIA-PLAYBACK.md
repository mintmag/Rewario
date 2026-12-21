# Stage 9.5.150 — Recipient-authorised in-gift voice/video playback

## Delivered in the development branch

- Added an account-free `recipient-gift-media` Edge Function for voice and video playback.
- The recipient must first successfully reveal the gift with the sender-shared reveal PIN. The function hashes the in-memory reveal token and verifies an active, unexpired `gift_access_sessions` row with `session_scope = reveal`.
- The function confirms that the gift reference belongs to that reveal session and that the gift is in a revealed lifecycle state.
- Only active media attachments for that exact digital gift are considered.
- Only private media objects in Rewario's gift-media bucket are eligible. Deleted, flagged or rejected media is not returned.
- The server creates short-lived signed playback URLs (five minutes). It does not return storage paths or public URLs.
- Each authorised playback URL issuance is recorded in `media_access_events`.
- Added inline audio and video players to the recipient's revealed gift card. The recipient presses play in the page; no download is required and media does not autoplay.
- The reveal bearer token remains in page memory only. It is not written to localStorage, sessionStorage, a URL, or analytics.
- Added a refresh control to request fresh playback URLs while the reveal session remains valid.
- Added CI type-check coverage and a browser security regression test for in-memory reveal-token handling and inline playback.

## Storage boundary

- Audio/video binaries remain in the private Supabase Storage bucket.
- PostgreSQL contains metadata, object references, upload-session state, attachment relationships and access events only.
- Playback uses a temporary signed URL issued only after the server verifies the reveal session and attachment relationship.
- A recipient who reloads after the reveal session expires must reveal the gift again before requesting fresh playback access.

## Remaining before production

- Add media retention scheduling, expiry/deletion jobs, orphan-upload cleanup, sender deletion controls and lifecycle rules that preserve required financial/gift records.
- Add deeper media inspection, codec validation, malware scanning and optional content moderation policy.
- Extend the same shared media architecture to physical Surprises and corporate gifting with their own ownership/permission checks.
- Add integration tests against a migrated Supabase test project for signed upload, recipient reveal, URL expiry, attachment isolation and denied cross-gift access.
- Confirm actual storage/bandwidth limits and costs before selecting production media quotas.

## Release boundary

- No live migration, Supabase Edge Function deployment, production Storage bucket creation, production deployment or PR merge was performed.
- The current new Rewario Supabase project still requires the planned migration bootstrap. The code relies on the existing migration 010 media metadata/session/attachment tables and migration 044 reveal sessions.
- Payment, notification, AI and external media providers remain untouched.
