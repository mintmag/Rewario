# Stage 9.5.173 — Recipient Help and PWA Access

## Delivered
- Added a direct Help Centre route to the digital-gift recipient reveal page.
- Added a direct Help Centre route to the voice/video message verification page.
- Added the PWA service-worker registration to both recipient journeys.
- Corrected escaped line-break text in both recipient HTML documents so markup is rendered cleanly.

## Recipient experience
- Recipients can reach help without first signing in to a customer account.
- The reveal and redemption credentials remain separate.
- The recipient media verification flow remains protected by its existing one-time verification process.
- No gift secrets, verification codes, or media access tokens are placed in navigation links.

## Scope
This is a customer-facing navigation and markup improvement. It does not alter gift authorization, redemption, media storage, verification, or delivery rules. No database migration, payment connection, provider activation, or production deployment is performed.
