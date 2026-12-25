# Stage 9.5.155 — Recipient service-media verification and inline player

## Customer experience
- Added a private, noindex recipient page at `/recipient/service-media.html`.
- The recipient chooses whether the gift is a physical Rewario Surprise or a corporate Rewario gift and enters the reference provided for that gift.
- The page requests a one-time code that is sent only to the phone number already recorded for the gift.
- The recipient enters the six-digit code and receives access to the eligible voice/video messages.
- Audio and video render as native inline players. No download is required to listen or watch.
- The page does not persist the recipient playback token. It is held only in page memory and cleared when the page is left.
- Refreshing the page requires a fresh verification code; no credential is placed in the URL or browser storage.

## Files
- `recipient/service-media.html`
- `js/service-media.js`
- `css/service-media.css`
- `service-worker.js` keeps all recipient routes network-only.

## Availability
This page is the recipient interface for the verification endpoints added in Stage 9.5.154. It still depends on the migration being applied, the functions being deployed, the Supabase public browser key being configured, an active approved SMS route and a recipient reference being delivered to the intended recipient. None of those production activation steps was performed in this stage.

## Not yet complete
- Add the recipient link/reference to physical-card QR or delivery communications.
- Include the recipient-specific corporate batch-item reference in corporate recipient communications.
- Add sender-side voice/video recording and attachment controls to Physical Surprises and corporate gifting.
- Confirm production media moderation, retention and deletion policies before enabling service-wide recordings.
