# Stage 9.5.152 — Physical Surprise and corporate gift media upload

## Delivered

Added the authenticated `upload-service-media` Edge Function for sender-side voice and video attachments to:

- Physical Surprise card-only order drafts.
- Individual corporate gift batch items.

Media binaries are uploaded directly to the existing private Storage bucket using a short-lived signed upload token. PostgreSQL stores the media asset metadata, upload session, ownership and attachment reference only.

## Authorisation

Physical Surprise uploads require the authenticated sender to own the card-only order, which must remain an unpaid draft.

Corporate uploads require an editable item in a draft batch and draft campaign, plus an active, verified corporate account and either the account's recorded owner identity or active membership in that account with the owner, business admin or campaign manager role. The function verifies the batch, campaign and account relationship server-side; it does not trust a corporate account ID supplied by the browser.

The same context checks are repeated when the upload is completed, not only when it is initiated. Upload size and MIME type are validated, consent is required, and a second active attachment for the same context/role is rejected by the database unique index.

## Deliberate boundaries

- This stage implements the secure sender-side upload API only. It does not yet add recording controls to the Surprise or corporate customer interfaces.
- It does not issue recipient playback links or access grants. Recipient playback must be connected to the appropriate Surprise reveal/recipient verification and corporate recipient identity/notification flow before it can be enabled.
- It does not change the media schema, apply migrations, deploy Edge Functions, or activate any provider.
- Uploads remain private. No public Storage URL is created.

## Validation

The shared GitHub workflow now type-checks this Edge Function and runs when its source or this stage document changes. A successful CI run is required before treating the endpoint as validated.
