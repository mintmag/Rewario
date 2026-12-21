# Stage 9.5.140 — Digital Gifts local voice/video capture and payment approval gate

## Delivered

- Added optional voice and video recording controls to the digital Gifts composer.
- Recording starts only after an explicit user action and browser permission prompt.
- Added stop, local preview, discard and download controls, with a 60-second capture limit and 25 MB size limit. Discarding an active recording suppresses finalisation and does not create a download.
- Recordings are not uploaded or attached to gifts. The page explains local-only handling and permission expectations.
- Added a fail-closed media upload service contract. It validates supported media types and size, then returns a clear unavailable state until private storage and consent controls are ready.
- Removed the Paystack checkout action from the customer Gifts draft journey. Customers can save an unfunded draft; no payment provider is invoked and no payment is collected.
- Updated the read-only post-deploy smoke assertion to expect all 73 existing migrations.

## Deliberately not activated

- No media upload, cloud recording storage, AI voice generation, SMS, WhatsApp, email, payment gateway, gift funding or gift activation.
- No schema migration, production deployment, Supabase migration or PR merge.

## Verification note

The preceding CI run applied all 73 migrations and passed the supplier membership smoke test. Its only failure was the final read-only post-deploy smoke assertion expecting 72 migrations; this stage updates that stale expectation to 73. A new CI run is required to confirm the correction.
