# Stage 9.5.217 — Recipient Portrait Moderation and Approval

## Scope

This stage adds the staff-side moderation gate for optional recipient portraits uploaded for digital Rewario Gifts and physical Rewario Surprises.

## Implemented

- The admin-recipient-portrait-moderation Edge Function is JWT-protected.
- The endpoint requires the review_recipient_portraits permission and applies a persistent rate limit.
- The queue returns only safe metadata. It does not return a storage path, signed URL, image URL or image bytes.
- A reviewer must decide approve/reject with a controlled reason code and a reviewer note.
- The database decision RPC locks the media row, accepts only ready, pending, private recipient portraits, and rejects self-review by the uploader.
- The media record remains private after approval. Rejection restricts the media and detaches active portrait attachments.
- Each decision is written to an append-only moderation event table. Application roles cannot read or mutate the event table directly.
- The RPC is executable only by service_role; the Edge Function performs the user permission check before invoking it.

## Migration and verification

Migration 096 adds the permission, event table, restricted decision RPC and immutability trigger. The full clean-stack bootstrap expects 96 migrations and runs the Stage 9.5.217 SQL smoke test. The shared workflow includes Deno type-check and regression-test paths for the endpoint.

The RPC grant must match its seven-argument PostgreSQL signature, including the optional request ID argument. The smoke test checks the same seven-argument signature.

## Deliberate boundaries

- Migration 096 has NOT been applied to hosted Supabase.
- The moderation Edge Function has NOT been deployed.
- The portrait upload UI is not yet connected to the upload-session function.
- No reviewer preview or signed image URL is issued.
- Approval is not permission to render, send or print the portrait. A separate audited access workflow and renderer/print proof process are required.
- No live database, storage bucket or third-party provider has been changed by this stage.
