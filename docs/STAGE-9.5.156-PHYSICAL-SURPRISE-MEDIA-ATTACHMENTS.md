# Stage 9.5.156 — Physical Surprise voice and video attachments

## Sender experience
- Added direct microphone and camera recording controls to the Rewario Surprises card-order form.
- Senders can also choose an existing audio or video recording from their device gallery.
- Recordings can be previewed and discarded before the order is saved.
- Explicit sharing permission is required before attachment.
- After the card-only order draft is created, the recording uploads directly to private object storage through a short-lived signed upload session. No download-and-reupload step is required.
- The sender can add a recording after saving the order or retry an unsuccessful upload while the order remains an editable unpaid draft.
- The order form prevents submission while a recording is still in progress.
- The existing shared Media Studio component is reused; its customer copy now refers to saving an order rather than only a gift.

## Storage and access
- Audio/video binaries remain in the private `rewario-gift-media-private` Storage bucket.
- PostgreSQL stores only metadata, consent, upload-session and attachment references.
- The upload endpoint rechecks sender ownership and requires the physical order to remain a card-only unpaid draft.
- Recipient playback is handled by the verified recipient journey in Stages 9.5.154–9.5.155 and remains dependent on production setup and delivery of the recipient reference.

## Files
- `customer/surprises/index.html`
- `customer/surprises/surprises.js`
- `js/services/media.service.js`
- `js/media-studio.js`
- `js/route-loading.test.js`

## Remaining
- Add the same recording and attachment controls to the corporate gifting workflow when its customer-facing campaign/batch editor is implemented.
- Add the recipient reference to physical card QR/recipient communications.
- Complete media lifecycle moderation and approved retention policy before production activation.
