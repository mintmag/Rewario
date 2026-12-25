# Stage 9.5.154 — Recipient phone verification and service-media grants

## Implemented
- Added `service_media_verification_challenges` for short-lived, single-use recipient OTP challenges. It stores hashes of the OTP and recipient contact, never the raw code or phone number.
- Added an atomic database verification function that serialises attempts, counts incorrect codes, enforces expiry and attempt limits, and consumes a correct code exactly once.
- Added `request-service-media-access`. It checks the recipient's contact against the contact already recorded on the gift, verifies service lifecycle eligibility, invalidates older outstanding codes for that gift, and sends a six-digit code through the configured active production Termii SMS route.
- Added `verify-service-media-access`. It consumes the OTP atomically, rechecks the gift and recipient contact, then issues a short-lived, 30-use hashed media playback grant.
- Physical Surprise verification is tied to the order reference and requires a paid, delivered card-only order.
- Corporate verification is tied to the exact batch-item ID and the recipient phone on that campaign recipient. The batch, campaign, item and recipient lifecycle states are rechecked before issuing a grant.
- Added database smoke coverage for wrong-code attempt counting, successful single-use verification, replay rejection and access-control grants.

## Customer flow contract
1. Recipient enters the reference for a delivered physical card, or the corporate gift's recipient-specific reference.
2. Rewario sends a one-time code to the phone number already recorded for that gift.
3. Recipient enters the code.
4. Rewario issues a short-lived playback token.
5. The recipient experience calls `recipient-service-media` with that token and plays eligible recordings inline.

The recipient must not be able to substitute a different phone number. Corporate references identify one batch item rather than a campaign-wide list.

## Operational prerequisites
- Production use requires a configured active production Termii SMS route and the server-side secrets `MEDIA_RECIPIENT_OTP_PEPPER`, `TERMII_API_KEY`, `TERMII_SENDER_ID`, and `TERMII_FROM`. These belong in the Edge Function secret store, never in browser code or Git.
- No provider was activated and no messages were sent as part of this code change.
- The new migration is code-only and has not been applied to Supabase.
- Customer-facing forms and inline playback controls still need to be connected to these endpoints.
- The endpoint must be type-checked and the SQL smoke test run in CI before this stage is considered verified.

## Security boundaries
- OTP lifetime: five minutes; maximum five attempts.
- SMS requests are rate-limited per IP and per recipient destination (three per destination per fifteen minutes).
- A new request invalidates earlier unconsumed challenges for the same gift.
- OTP verification is atomic and one-time.
- Playback grant lifetime: fifteen minutes; up to thirty media-access requests.
- Playback object URLs remain independently short-lived.
- All recipient access endpoints use their own token or OTP controls and are configured without Supabase JWT because recipients may be guests.

## Files
- `supabase/migrations/074_service_media_recipient_verification.sql`
- `tests/sql/074_service_media_recipient_verification_smoke.sql`
- `supabase/functions/request-service-media-access/index.ts`
- `supabase/functions/verify-service-media-access/index.ts`
- `supabase/functions/recipient-service-media/index.ts`
- `supabase/config.toml`
- `.github/workflows/shared-tests.yml`
