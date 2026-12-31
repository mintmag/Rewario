# Stage 9.5.214 — Optional Recipient Portrait Composer (UI / local preview)

## Implemented

- Added an optional portrait selector to both the digital Rewario Gifts form and the physical Rewario Surprises card designer.
- Added three presentation presets: elegant framed portrait, circular portrait and editorial portrait panel.
- Added remove/replace controls and accessible status messaging.
- Added shared browser-side validation for JPEG, PNG and WebP; maximum file size 8 MiB; image decoding and minimum dimensions of 320 × 320 pixels.
- Added a print-resolution advisory when the shorter image edge is below 1,200 pixels. This is a warning, not a guarantee of print quality.
- Added explicit sender permission confirmation when a photo is selected. The sender may continue without a photo.
- Preview object URLs are revoked when the photo is removed or replaced.

## Important current boundary

This stage deliberately provides a local browser preview only. The selected image is not uploaded, persisted, added to the gift/order payload, shared with a recipient, or sent to a printer. The UI says this clearly. This avoids placing personal photographs in public storage or pretending a photo has been attached when no private upload and access-control workflow exists.

## Required follow-on implementation

1. Private, authenticated upload tied to the sender-owned gift/order draft.
2. Server-side file signature validation, safe decoding/re-encoding, metadata stripping, storage quotas and private object keys.
3. Short-lived authorised preview access and scoped operational print access.
4. Digital card renderer integration.
5. Physical print proof integration, print resolution/bleed checks and sender proof approval.
6. Retention, deletion, access audit and abandoned-upload cleanup.
7. Corporate campaign photo permissions and bulk-recipient image handling.

No schema migration, storage bucket, payment, provider activation, print dispatch or production deployment was introduced in this stage.
