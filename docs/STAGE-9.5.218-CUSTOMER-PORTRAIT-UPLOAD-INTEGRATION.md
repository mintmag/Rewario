# Stage 9.5.218 — Customer Recipient Portrait Upload Integration

## Implemented

- Added `uploadRecipientPortrait` to the shared media service.
- The upload requires an authenticated Supabase session, an explicit permission confirmation, a supported context, a valid draft UUID, and a JPEG/PNG/WebP file no larger than 8 MB.
- The client asks the authenticated `upload-recipient-portrait` Edge Function to create a short-lived upload session, uploads the bytes directly to the private bucket, and calls the completion action.
- The server checks that the digital gift is the sender's own draft, or that the physical card order is the sender's own unpaid draft order with a physical card.
- The server checks actual file signature/dimensions before attaching the media and queueing sanitisation.
- Digital Gifts and physical Surprises now upload after the draft exists, so the media attachment is bound to a stable server-created gift/order ID.
- Both journeys now provide an in-session retry control for failed photo uploads. A retry reuses the existing draft ID and does not create a second gift or order.
- Customer-facing copy explains that an uploaded portrait is not displayed or sent to print until sanitisation, independent moderation approval and the separate secure rendering/print workflow are complete.

## Contract checks

- The browser helper expects the standard `invokeAuthenticatedFunction` response envelope and consumes its `data` payload.
- The server's create response provides `media_id`, `bucket`, `path`, `upload_token` and `confirmation_token`; the completion response is accepted only when the shared helper sees `success: true` and a `data` object.
- The browser preview component remains local-only; upload orchestration is deliberately in the post-draft customer flow.
- The optional portrait does not block saving a gift or physical card order.

## Verification and limits

- Added regression assertions for the retry paths.
- The latest previously checked commit had no GitHub Actions push runs; Vercel reported a build-rate-limit failure. The new commits therefore must not be described as CI-verified.
- Migrations 095 and 096 have not been applied to hosted Supabase.
- No Edge Functions have been deployed and no live bucket or provider has been changed.
- A selected file exists only in the current page session. If the page is refreshed after an upload failure, the sender must select the photo again before retrying.
- Approved portraits remain private. No customer-facing signed URL, card renderer integration or print-proof dispatch is enabled by this stage.
